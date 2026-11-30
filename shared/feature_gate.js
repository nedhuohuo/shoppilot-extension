/**
 * 4 大端到端流程功能开关前端门控辅助工具（Dashboard / Sidepanel / Content Scripts 共享）。
 *
 * 安全约束：只读取 Service Worker 下发的脱敏 authState（user / tenant / features），绝不接触任何 Token。
 */

import { FEATURE_KEYS, MSG, hasFeature } from './protocol.js';

export const DASHBOARD_NAV_SPECS = Object.freeze([
  { key: 'products', hash: '#products', label: '商品资料总览', feature: FEATURE_KEYS.DATA_CAPTURE },
  { key: 'profit', hash: '#profit', label: '📊 经营利润与退货', feature: FEATURE_KEYS.DATA_ANALYTICS },
  { key: 'kb', hash: '#kb', label: '📚 品牌知识库', feature: FEATURE_KEYS.DATA_CAPTURE },
  { key: 'publications', hash: '#publications', label: '三平台发布台账', feature: FEATURE_KEYS.PLATFORM_PUBLISH },
  { key: 'chat', hash: '#chat', label: '💬 AI 资料库助手', feature: FEATURE_KEYS.AI_CHAT },
  { key: 'ai', hash: '#ai', label: '✨ AI 能力与规范中心', feature: FEATURE_KEYS.AI_CHAT },
  { key: 'admin', hash: '#admin', label: '🛡️ 用户与权限管理', adminOnly: true },
  { key: 'settings', hash: '#settings', label: '系统与连接设置', alwaysVisible: true },
]);

export function getVisibleDashboardNavItems(authState) {
  const isAdmin = authState?.user?.role === 'admin';
  return DASHBOARD_NAV_SPECS.filter((item) => {
    if (item.alwaysVisible) return true;
    if (item.adminOnly) return Boolean(authState?.authenticated && isAdmin);
    if (item.feature) return hasFeature(authState, item.feature);
    return true;
  });
}

export function isDashboardViewAllowed(viewKey, authState) {
  if (!authState?.authenticated) return false;
  if (viewKey === 'settings') return true;
  if (viewKey === 'admin') return authState.user?.role === 'admin';
  if (viewKey === 'product_detail') {
    return hasFeature(authState, FEATURE_KEYS.DATA_CAPTURE) || hasFeature(authState, FEATURE_KEYS.PLATFORM_PUBLISH);
  }
  const spec = DASHBOARD_NAV_SPECS.find((item) => item.key === viewKey);
  if (!spec) return true;
  if (spec.alwaysVisible) return true;
  if (spec.adminOnly) return authState.user?.role === 'admin';
  return spec.feature ? hasFeature(authState, spec.feature) : true;
}

export function getFirstAllowedDashboardHash(authState) {
  const visible = getVisibleDashboardNavItems(authState);
  return visible.length > 0 ? visible[0].hash : '#settings';
}

export function getRequiredFeatureForView(viewKey) {
  if (viewKey === 'product_detail') return FEATURE_KEYS.DATA_CAPTURE;
  const spec = DASHBOARD_NAV_SPECS.find((item) => item.key === viewKey);
  return spec?.feature || '';
}

export function isRuntimeContextValid() {
  if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
    return false;
  }
  if ('id' in chrome.runtime && !chrome.runtime.id) {
    return false;
  }
  return true;
}

export function safeSendRuntimeMessage(message) {
  return new Promise((resolve) => {
    if (!isRuntimeContextValid()) {
      resolve({ ok: false, error: '扩展上下文已更新，请刷新当前页面' });
      return;
    }
    try {
      chrome.runtime.sendMessage(message, (response) => {
        const lastErr = typeof chrome !== 'undefined' ? chrome.runtime?.lastError : null;
        if (lastErr) {
          resolve({ ok: false, error: lastErr.message || '后台通信异常' });
          return;
        }
        resolve(response || { ok: false, error: '后台无响应' });
      });
    } catch (err) {
      resolve({ ok: false, error: String(err?.message || err || '扩展上下文已失效，请刷新当前页面') });
    }
  });
}

/**
 * 供第三方电商页内容脚本浮条使用：
 * - 向 SW 请求脱敏登录态与 4 开关，绝不接触任何令牌；
 * - 监听 AUTH_STATE_CHANGED 广播实时响应管理员开关调整或登录登出。
 */
export function watchContentFeatureGate({ featureKey, onChange }) {
  let latestState = { authenticated: false, features: {}, allowed: false };

  function emit(raw) {
    const auth = raw && typeof raw === 'object' ? raw : { authenticated: false, features: {} };
    const allowed = Boolean(auth.authenticated && !auth.must_change_password && hasFeature(auth, featureKey));
    latestState = { ...auth, allowed };
    try {
      onChange?.(latestState);
    } catch {
      // ignore subscriber errors
    }
    return latestState;
  }

  async function queryNow() {
    const resp = await safeSendRuntimeMessage({ type: MSG.AUTH_GET_STATE, payload: {} });
    if (!resp?.ok) {
      return emit({ authenticated: false, features: {} });
    }
    return emit(resp.data);
  }

  function listener(message) {
    if (message?.type === MSG.AUTH_STATE_CHANGED) {
      emit(message.auth || message);
    }
  }

  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener(listener);
    }
  } catch {
    // ignore invalidated context
  }

  return {
    queryNow,
    getState: () => latestState,
    destroy: () => {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
          chrome.runtime.onMessage.removeListener(listener);
        }
      } catch {
        // ignore invalidated context
      }
    },
  };
}

/**
 * 供 5 个电商页悬浮条在入口处调用：
 * - 仅当已登录且对应流程开关开启时才放行挂载（未登录或未开通时不发业务请求、不渲染浮条）；
 * - 挂载后持续监听 AUTH_STATE_CHANGED，被登出或管理员关闭开关时立即隐藏宿主节点，重新开启时自动恢复。
 */
export function ensureContentFeatureOrWait({ featureKey, hostId }) {
  return new Promise((resolve) => {
    let resolved = false;
    function syncHostVisibility(allowed) {
      if (typeof document === 'undefined' || !hostId) return;
      const host = document.getElementById(hostId);
      if (host) {
        host.style.display = allowed ? '' : 'none';
      }
    }
    const gate = watchContentFeatureGate({
      featureKey,
      onChange(st) {
        syncHostVisibility(st.allowed);
        if (!resolved && st.allowed) {
          resolved = true;
          resolve(gate);
        }
      },
    });
    void gate.queryNow();
  });
}
