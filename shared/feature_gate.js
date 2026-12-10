/**
 * 4 大端到端流程功能开关前端门控辅助工具（Dashboard / Sidepanel / Content Scripts 共享）。
 *
 * 安全约束：只读取 Service Worker 下发的脱敏 authState（user / tenant / features），绝不接触任何 Token。
 */

import { FEATURE_KEYS, MSG, hasFeature } from './protocol.js';

export const DASHBOARD_NAV_GROUPS = Object.freeze([
  { key: 'assets', label: '资产与发布' },
  { key: 'ops', label: '经营与智能' },
  { key: 'system', label: '系统管理' },
]);

export const DASHBOARD_NAV_SPECS = Object.freeze([
  { key: 'products', hash: '#products', label: '商品中心', group: 'assets', icon: 'box', feature: FEATURE_KEYS.DATA_CAPTURE },
  { key: 'profit', hash: '#profit', label: '经营驾驶舱', group: 'ops', icon: 'chart', feature: FEATURE_KEYS.DATA_ANALYTICS },
  { key: 'kb', hash: '#kb', label: '品牌知识库', group: 'assets', icon: 'book', feature: FEATURE_KEYS.DATA_CAPTURE },
  { key: 'publications', hash: '#publications', label: '发布台账', group: 'assets', icon: 'send', feature: FEATURE_KEYS.PLATFORM_PUBLISH },
  { key: 'chat', hash: '#chat', label: 'AI 助手', group: 'ops', icon: 'message', feature: FEATURE_KEYS.AI_CHAT },
  { key: 'ai', hash: '#ai', label: 'AI 与规范', group: 'system', icon: 'sliders', feature: FEATURE_KEYS.AI_CHAT },
  { key: 'admin', hash: '#admin', label: '用户与权限', group: 'system', icon: 'shield', adminOnly: true },
  { key: 'settings', hash: '#settings', label: '系统设置', group: 'system', icon: 'settings', alwaysVisible: true },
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

export function getGroupedDashboardNavItems(authState) {
  const visible = getVisibleDashboardNavItems(authState);
  const groupOrder = { assets: ['products', 'publications', 'kb'], ops: ['profit', 'chat'], system: ['ai', 'admin', 'settings'] };
  return DASHBOARD_NAV_GROUPS
    .map((group) => {
      const order = groupOrder[group.key] || [];
      const items = visible
        .filter((item) => item.group === group.key)
        .sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
      return { ...group, items };
    })
    .filter((group) => group.items.length > 0);
}

export function isDashboardViewAllowed(viewKey, authState) {
  if (!authState?.authenticated) return false;
  if (viewKey === 'settings') return true;
  if (viewKey === 'admin') return authState.user?.role === 'admin';
  if (viewKey === 'product_detail') {
    return hasFeature(authState, FEATURE_KEYS.DATA_CAPTURE) || hasFeature(authState, FEATURE_KEYS.PLATFORM_PUBLISH);
  }
  const spec = DASHBOARD_NAV_SPECS.find((item) => item.key === viewKey);
  if (!spec) return false;
  if (spec.alwaysVisible) return true;
  if (spec.adminOnly) return authState.user?.role === 'admin';
  return spec.feature ? hasFeature(authState, spec.feature) : true;
}

export function getFirstAllowedDashboardHash(authState) {
  const visible = getVisibleDashboardNavItems(authState);
  return visible.length > 0 ? visible[0].hash : '#settings';
}

export function resolveLandingDashboardHash(viewKey, currentHash, authState) {
  if (!authState?.authenticated || authState?.must_change_password) return '';
  const cleanHash = String(currentHash || '').replace(/^#/, '').trim();
  if (!cleanHash || !isDashboardViewAllowed(viewKey, authState)) {
    return getFirstAllowedDashboardHash(authState);
  }
  return '';
}

export function getVisibleFeatureSpecs(authState) {
  if (!authState?.authenticated) return [];
  const catalog = Array.isArray(authState.feature_catalog) ? authState.feature_catalog : [];
  if (authState.user?.role === 'admin') return catalog;
  return catalog.filter((spec) => spec && hasFeature(authState, spec.key));
}

export function getWorkspaceSubtitle(authState) {
  if (!authState?.authenticated) return '多租户独立工作台';
  if (hasFeature(authState, FEATURE_KEYS.PLATFORM_PUBLISH)) {
    return 'PDD → 淘宝千牛 → 京东 · 人工确认发布';
  }
  const enabled = [];
  if (hasFeature(authState, FEATURE_KEYS.DATA_CAPTURE)) enabled.push('商品资料');
  if (hasFeature(authState, FEATURE_KEYS.DATA_ANALYTICS)) enabled.push('经营分析');
  if (hasFeature(authState, FEATURE_KEYS.AI_CHAT)) enabled.push('AI 助手');
  if (enabled.length === 1) {
    if (enabled[0] === '经营分析') return '经营利润与退货分析工作台';
    if (enabled[0] === '商品资料') return '商品资料与品牌知识库工作台';
    return 'AI 智能助手工作台';
  }
  if (enabled.length > 1) return `${enabled.join(' · ')}工作台`;
  return '多租户独立工作台';
}

export function buildSidepanelIdleHint(authState) {
  const parts = [];
  if (hasFeature(authState, FEATURE_KEYS.DATA_CAPTURE)) {
    parts.push('打开淘宝/天猫商品页可采集入库；打开小红书/抖音视频页可无水印解析并存入产品留档区');
  }
  if (hasFeature(authState, FEATURE_KEYS.PLATFORM_PUBLISH)) {
    parts.push('打开拼多多 / 千牛 / 京东素材空间或发布页可自动唤醒悬浮作业条');
  }
  if (hasFeature(authState, FEATURE_KEYS.DATA_ANALYTICS)) {
    parts.push('打开拼多多或淘宝推广 / 订单 / 售后报表页可半自动采集与导入经营数据');
  }
  if (parts.length > 0) return `${parts.join('；')}。`;
  return '点击上方「全屏工作台」进入当前账号已开通的功能页面。';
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
