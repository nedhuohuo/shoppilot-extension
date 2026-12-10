/**
 * 共享悬浮磨砂 Shadow DOM 顶部条组件（单行紧凑顶条 + 边缘胶囊收起 + 独立贴边角落日志浮窗 + 单行迷你动态条）
 *
 * 契约（供商品采集条、素材空间上传条、发布页填充条共同复用）：
 * createShadowBar({ id, title, badgeText, badgeTone = 'neutral', drawerTitle = '运行日志',
 *                   defaultDock = 'br', defaultDrawerSize = 'compact',
 *                   onCollapseChange, onDrawerChange, onOpenSidePanel })
 * -> { host, shadow, barEl, drawerEl, tickerEl, setTitle, setBadge, setMidContent, setActions,
 *      setDrawerContent, toggleDrawer, isDrawerOpen, setDockPosition, setDrawerSize,
 *      setLiveTicker, clearLiveTicker, setAlertCount, incrementAlertCount, clearAlertCount,
 *      getAlertCount, setCollapsed, destroy }
 *
 * 安全规范：严禁使用 innerHTML，所有节点均由 dom_primitives.js 的 el() 构建。
 */

import { clearNode, el } from '../shared/dom_primitives.js';

const VALID_TONES = new Set(['neutral', 'primary', 'success', 'warn', 'danger', 'ok']);
const VALID_DOCKS = ['br', 'tr', 'bl'];
const DOCK_LABELS = {
  br: '右下',
  tr: '右上',
  bl: '左下',
};
const VALID_SIZES = new Set(['compact', 'wide']);
const VALID_BAR_POSITIONS = new Set(['top', 'bottom']);
const DOCK_STORAGE_KEY = 'sp_shadow_bar_dock_pos';
const BAR_POS_STORAGE_KEY = 'sp_shadow_bar_vertical_pos';

const SHADOW_BAR_CSS = `
:host {
  all: initial;
  --sp-bg: #ffffff;
  --sp-surface: #f5f5f7;
  --sp-surface-warm: #fbfbfd;
  --sp-fg: #1d1d1f;
  --sp-fg-secondary: #424245;
  --sp-muted: #6e6e73;
  --sp-border: #d2d2d7;
  --sp-border-soft: #e8e8ed;
  --sp-primary: #0071e3;
  --sp-primary-hover: #0077ed;
  --sp-primary-fg: #ffffff;
  --sp-success: #15803d;
  --sp-success-bg: #ecfdf3;
  --sp-success-border: #bbf7d0;
  --sp-warn: #b45309;
  --sp-warn-bg: #fffbeb;
  --sp-warn-border: #fde68a;
  --sp-danger: #b91c1c;
  --sp-danger-bg: #fef2f2;
  --sp-danger-border: #fecaca;
  --sp-radius-sm: 8px;
  --sp-radius-md: 12px;
  --sp-radius-pill: 999px;
  --sp-shadow-bar: 0 10px 30px rgba(0, 0, 0, 0.10), 0 1px 3px rgba(0, 0, 0, 0.06);
  --sp-font: "SF Pro Text", -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", Arial, sans-serif;
  --sp-mono: "SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace;
  font-family: var(--sp-font);
  color: var(--sp-fg);
}

*, *::before, *::after {
  box-sizing: border-box;
}

.sb-shell {
  position: fixed;
  top: 8px;
  left: 50%;
  transform: translateX(-50%);
  width: min(1160px, calc(100vw - 24px));
  z-index: 2147483640;
  font-family: var(--sp-font);
  color: var(--sp-fg);
}

.sb-shell.pos-bottom {
  top: auto;
  bottom: 10px;
}

.sb-shell.is-collapsed {
  display: none;
}

.sb-bar {
  min-height: 36px;
  padding: 4px 10px;
  display: flex;
  flex-wrap: nowrap;
  overflow-x: auto;
  scrollbar-width: none;
  align-items: center;
  gap: 6px;
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border: 1px solid var(--sp-border-soft);
  border-radius: 12px;
  box-shadow: var(--sp-shadow-bar);
  font-size: 12px;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
}

.sb-bar::-webkit-scrollbar {
  display: none;
}

.sb-bar button:focus-visible,
.sb-bar select:focus-visible,
.sb-bar input:focus-visible,
.sb-drawer button:focus-visible,
.sb-drawer input:focus-visible,
.sb-drawer select:focus-visible,
.sb-drawer [tabindex]:focus-visible,
.sb-ticker button:focus-visible,
.sb-capsule:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px #ffffff, 0 0 0 4px var(--sp-primary);
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}

.sb-left {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  max-width: 340px;
}

.sb-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--sp-primary);
  flex-shrink: 0;
}

.sb-title {
  font-weight: 600;
  font-size: 12.5px;
  color: var(--sp-fg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 170px;
}

.sb-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--sp-radius-pill);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  max-width: 190px;
  overflow: hidden;
  text-overflow: ellipsis;
  border: 1px solid transparent;
}

button.sb-badge {
  min-height: 24px;
  cursor: pointer;
}

.sb-badge.tone-neutral {
  background: var(--sp-surface);
  color: var(--sp-fg-secondary);
  border-color: var(--sp-border-soft);
}
.sb-badge.tone-primary {
  background: #e8f3ff;
  color: #005bb8;
  border-color: #bfdbfe;
}
.sb-badge.tone-success {
  background: var(--sp-success-bg);
  color: var(--sp-success);
  border-color: var(--sp-success-border);
}
.sb-badge.tone-warn {
  background: var(--sp-warn-bg);
  color: var(--sp-warn);
  border-color: var(--sp-warn-border);
}
.sb-badge.tone-danger {
  background: var(--sp-danger-bg);
  color: var(--sp-danger);
  border-color: var(--sp-danger-border);
}

.sb-mid {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  overflow: hidden;
  white-space: nowrap;
}
.sb-mid > * {
  white-space: nowrap;
}
.sb-mid > .sb-mono {
  flex-shrink: 0;
}

.sb-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  flex-wrap: nowrap;
}

.sb-collapse-btn {
  appearance: none;
  border: 1px solid var(--sp-border-soft);
  background: var(--sp-surface-warm);
  color: var(--sp-muted);
  border-radius: var(--sp-radius-sm);
  height: 28px;
  padding: 0 7px;
  font-size: 12px;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.15s ease, color 0.15s ease;
}
.sb-collapse-btn:hover {
  background: var(--sp-surface);
  color: var(--sp-fg);
}

/* 独立贴边角落浮窗（不再挂在顶部条下方全宽遮挡页面中央） */
.sb-drawer {
  position: fixed;
  z-index: 2147483641;
  width: min(380px, calc(100vw - 24px));
  max-height: min(340px, 42vh);
  background: rgba(255, 255, 255, 0.97);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border: 1px solid var(--sp-border);
  border-radius: 12px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.14), 0 2px 6px rgba(0, 0, 0, 0.08);
  display: none;
  flex-direction: column;
  overflow: hidden;
  font-family: var(--sp-font);
  font-size: 12px;
  color: var(--sp-fg);
}
.sb-drawer.is-open {
  display: flex;
}
.sb-drawer.size-wide {
  width: min(460px, calc(100vw - 24px));
  max-height: min(620px, 68vh);
}
.sb-drawer.dock-br {
  right: 14px;
  bottom: 14px;
}
.sb-drawer.dock-tr {
  right: 14px;
  top: 62px;
}
.sb-drawer.dock-bl {
  left: 14px;
  bottom: 14px;
}
.sb-drawer.dock-br.bar-pos-bottom,
.sb-drawer.dock-bl.bar-pos-bottom {
  bottom: 58px;
}

.sb-drawer-header {
  height: 34px;
  flex-shrink: 0;
  padding: 0 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  background: var(--sp-surface-warm);
  border-bottom: 1px solid var(--sp-border-soft);
}
.sb-drawer-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.sb-drawer-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--sp-fg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sb-drawer-controls {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.sb-icon-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--sp-muted);
  border-radius: 6px;
  min-width: 24px;
  min-height: 24px;
  height: 24px;
  padding: 0 6px;
  font-size: 12px;
  font-family: var(--sp-font);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  white-space: nowrap;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
.sb-icon-btn:hover {
  background: var(--sp-surface);
  border-color: var(--sp-border-soft);
  color: var(--sp-fg);
}

.sb-drawer-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 8px 10px;
  min-height: 0;
}

/* 单行迷你实时动态条（Live Ticker，默认不遮挡原生弹窗） */
.sb-ticker {
  position: fixed;
  z-index: 2147483640;
  display: none;
  align-items: center;
  gap: 2px;
  height: 32px;
  max-width: min(380px, calc(100vw - 24px));
  padding: 0 4px 0 0;
  border-radius: var(--sp-radius-pill);
  background: rgba(255, 255, 255, 0.95);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border: 1px solid var(--sp-border);
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.10), 0 1px 3px rgba(0, 0, 0, 0.06);
  font-family: var(--sp-font);
  font-size: 12px;
  color: var(--sp-fg);
}
.sb-ticker-main {
  appearance: none;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  padding: 0 4px 0 10px;
  border-radius: var(--sp-radius-pill);
  cursor: pointer;
  text-align: left;
}
.sb-ticker.is-visible {
  display: inline-flex;
}
.sb-ticker.dock-br {
  right: 14px;
  bottom: 14px;
}
.sb-ticker.dock-tr {
  right: 14px;
  top: 62px;
}
.sb-ticker.dock-bl {
  left: 14px;
  bottom: 14px;
}
.sb-ticker.dock-br.bar-pos-bottom,
.sb-ticker.dock-bl.bar-pos-bottom {
  bottom: 58px;
}
.sb-ticker.tone-warn {
  background: var(--sp-warn-bg);
  border-color: var(--sp-warn-border);
  color: #92400e;
}
.sb-ticker.tone-danger {
  background: var(--sp-danger-bg);
  border-color: var(--sp-danger-border);
  color: var(--sp-danger);
}
.sb-ticker.tone-success {
  background: var(--sp-success-bg);
  border-color: var(--sp-success-border);
  color: #166534;
}
.sb-ticker-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--sp-primary);
}
.sb-ticker.tone-warn .sb-ticker-dot { background: var(--sp-warn); }
.sb-ticker.tone-danger .sb-ticker-dot { background: var(--sp-danger); }
.sb-ticker.tone-success .sb-ticker-dot { background: var(--sp-success); }
.sb-ticker.tone-neutral .sb-ticker-dot { background: var(--sp-muted); }

.sb-ticker-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1 1 auto;
  min-width: 0;
}
.sb-ticker-open {
  font-size: 12px;
  font-weight: 600;
  color: var(--sp-primary);
  flex-shrink: 0;
}
.sb-ticker-close {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--sp-muted);
  font-size: 13px;
  line-height: 1;
  min-width: 24px;
  min-height: 24px;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.sb-ticker-close:hover {
  background: rgba(0, 0, 0, 0.06);
  color: var(--sp-fg);
}

.sb-alert-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--sp-danger);
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  font-family: var(--sp-mono);
  font-variant-numeric: tabular-nums;
  line-height: 1;
  margin-left: 3px;
}

.sb-capsule {
  position: fixed;
  top: 10px;
  right: 12px;
  z-index: 2147483640;
  display: none;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 12px;
  border-radius: var(--sp-radius-pill);
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(14px);
  border: 1px solid var(--sp-border);
  box-shadow: var(--sp-shadow-bar);
  cursor: pointer;
  font-family: var(--sp-font);
  font-size: 12px;
  font-weight: 600;
  color: var(--sp-fg);
}
.sb-capsule.pos-bottom {
  top: auto;
  bottom: 10px;
}
.sb-capsule.is-visible {
  display: inline-flex;
}

/* 供子栏复用的通用按钮、进度条与等宽微件样式 */
.sb-btn {
  appearance: none;
  border: 1px solid var(--sp-border);
  background: var(--sp-bg);
  color: var(--sp-fg);
  border-radius: var(--sp-radius-sm);
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 600;
  font-family: var(--sp-font);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  transition: background 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
}
.sb-btn:hover:not(:disabled) {
  background: var(--sp-surface);
}
.sb-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.sb-btn-primary {
  background: var(--sp-primary);
  border-color: var(--sp-primary);
  color: var(--sp-primary-fg);
}
.sb-btn-primary:hover:not(:disabled) {
  background: var(--sp-primary-hover);
}
.sb-btn-success {
  background: var(--sp-success);
  border-color: var(--sp-success);
  color: #ffffff;
}
.sb-btn-warn {
  background: var(--sp-warn);
  border-color: var(--sp-warn);
  color: #ffffff;
}
.sb-btn-danger {
  background: var(--sp-danger);
  border-color: var(--sp-danger);
  color: #ffffff;
}
.sb-btn-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--sp-fg-secondary);
}
.sb-btn-ghost:hover:not(:disabled) {
  background: var(--sp-surface);
}
.sb-btn.is-active,
.sb-btn.is-active:hover:not(:disabled) {
  background: var(--sp-fg);
  border-color: var(--sp-fg);
  color: #ffffff;
}

.sb-mono {
  font-family: var(--sp-mono);
  font-size: 12px;
}

.sb-muted {
  color: var(--sp-muted);
  font-size: 12px;
}

.sb-select {
  height: 28px;
  padding: 0 8px;
  border-radius: var(--sp-radius-sm);
  border: 1px solid var(--sp-border);
  background: var(--sp-bg);
  color: var(--sp-fg);
  font-size: 12px;
  font-family: var(--sp-font);
  min-width: 110px;
  max-width: 180px;
  flex: 0 1 160px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sb-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--sp-fg-secondary);
  cursor: pointer;
  white-space: nowrap;
}

.sb-check-group {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.sb-progress-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
}

.sb-progress-track {
  width: 110px;
  height: 6px;
  border-radius: var(--sp-radius-pill);
  background: var(--sp-border-soft);
  overflow: hidden;
  flex-shrink: 0;
}

.sb-progress-fill {
  width: 100%;
  height: 100%;
  border-radius: var(--sp-radius-pill);
  background: var(--sp-primary);
  transform-origin: left center;
  transform: scaleX(var(--sb-progress, 1));
  transition: transform 0.2s ease, width 0.2s ease;
  will-change: transform;
}

.sb-text-ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sb-banner-danger {
  padding: 3px 9px;
  border-radius: var(--sp-radius-sm);
  background: var(--sp-danger-bg);
  border: 1px solid var(--sp-danger-border);
  color: var(--sp-danger);
  font-size: 12px;
  font-weight: 600;
}

.sb-banner-warn {
  padding: 3px 9px;
  border-radius: var(--sp-radius-sm);
  background: var(--sp-warn-bg);
  border: 1px solid var(--sp-warn-border);
  color: var(--sp-warn);
  font-size: 12px;
  font-weight: 600;
}

.sb-banner-success {
  padding: 3px 9px;
  border-radius: var(--sp-radius-sm);
  background: var(--sp-success-bg);
  border: 1px solid var(--sp-success-border);
  color: var(--sp-success);
  font-size: 12px;
  font-weight: 600;
}
`;

function normalizeTone(tone) {
  if (tone === 'ok') return 'success';
  return VALID_TONES.has(tone) ? tone : 'neutral';
}

function normalizeDock(pos) {
  return VALID_DOCKS.includes(pos) ? pos : 'br';
}

function normalizeSize(size) {
  return VALID_SIZES.has(size) ? size : 'compact';
}

function normalizeBarPosition(pos) {
  return VALID_BAR_POSITIONS.has(pos) ? pos : 'top';
}

function appendNodes(target, nodes) {
  for (const item of nodes.flat(Infinity)) {
    if (item === undefined || item === null || item === false) continue;
    if (typeof Node !== 'undefined' && item instanceof Node) {
      target.append(item);
    } else if (typeof item === 'object' && item.nodeType) {
      target.append(item);
    } else {
      target.append(document.createTextNode(String(item)));
    }
  }
}

export function createShadowBar({
  id = 'pdd-ext-shadow-bar',
  title = '电商发布助手',
  badgeText = '',
  badgeTone = 'neutral',
  drawerTitle = '运行日志',
  defaultDock = 'br',
  defaultDrawerSize = 'compact',
  onCollapseChange = null,
  onDrawerChange = null,
  onOpenSidePanel = null,
} = {}) {
  const existing = document.getElementById(id);
  if (existing) existing.remove();

  const host = el('div', { id });
  const shadow = host.attachShadow({ mode: 'open' });

  // 注入共享 Design Tokens（若在扩展环境中则加载 tokens.css）
  if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
    const tokenLink = el('link', {
      rel: 'stylesheet',
      href: chrome.runtime.getURL('shared/tokens.css'),
    });
    shadow.append(tokenLink);
  }
  const styleEl = el('style');
  styleEl.textContent = SHADOW_BAR_CSS;
  shadow.append(styleEl);

  let isCollapsed = false;
  let barPosition = 'top';
  let drawerOpen = false;
  let userClosedDrawer = false;
  let currentTitle = String(title ?? '');
  let currentTone = normalizeTone(badgeTone);
  let dockPosition = normalizeDock(defaultDock);
  let drawerSize = normalizeSize(defaultDrawerSize);
  let tickerText = '';
  let tickerTone = 'neutral';
  let tickerDismissed = false;
  let alertCount = 0;

  const titleEl = el('span', { className: 'sb-title', title: currentTitle }, currentTitle);
  const badgeEl = el('span', { className: `sb-badge tone-${currentTone}`, title: badgeText || '' }, badgeText || '');
  if (!badgeText) badgeEl.style.display = 'none';

  const capsuleTitleEl = el('span', null, currentTitle);
  const capsuleBadgeEl = el('span', { className: `sb-badge tone-${currentTone}` }, badgeText || currentTitle);
  const midEl = el('div', { className: 'sb-mid' });
  const actionsEl = el('div', { className: 'sb-actions' });

  const posToggleBtn = el(
    'button',
    {
      type: 'button',
      className: 'sb-collapse-btn sb-pos-btn',
      'data-role': 'bar-pos-toggle',
      'aria-label': '切换悬浮条停靠位置',
      title: '将悬浮条移至页面底部（避免遮挡顶栏）',
      onClick: () => toggleBarPosition({ persist: true }),
    },
    '置底',
  );

  const collapseBtn = el(
    'button',
    {
      type: 'button',
      className: 'sb-collapse-btn',
      title: '收起为右侧悬浮胶囊',
      onClick: () => setCollapsed(true),
    },
    '收起',
  );

  const barEl = el(
    'div',
    { className: 'sb-bar', role: 'region', 'aria-label': currentTitle },
    el(
      'div',
      { className: 'sb-left' },
      el('span', { className: 'sb-dot', 'aria-hidden': 'true' }),
      titleEl,
      badgeEl,
    ),
    midEl,
    actionsEl,
    posToggleBtn,
    collapseBtn,
  );

  const shellEl = el('div', { className: 'sb-shell' }, barEl);

  // 独立贴边角落浮窗
  const dockBtn = el(
    'button',
    {
      type: 'button',
      className: 'sb-icon-btn',
      'data-role': 'dock-switch',
      title: '切换停靠位置（右下 / 右上 / 左下）',
      onClick: () => {
        const nextIdx = (VALID_DOCKS.indexOf(dockPosition) + 1) % VALID_DOCKS.length;
        setDockPosition(VALID_DOCKS[nextIdx], { persist: true });
      },
    },
    `停靠:${DOCK_LABELS[dockPosition]}`,
  );

  const miniBtn = el(
    'button',
    {
      type: 'button',
      className: 'sb-icon-btn',
      'data-role': 'drawer-mini',
      title: '折叠为单行迷你动态条',
      onClick: () => {
        tickerDismissed = false;
        toggleDrawer(false, { userInitiated: true });
      },
    },
    '迷你',
  );

  const sidePanelBtn =
    typeof onOpenSidePanel === 'function'
      ? el(
          'button',
          {
            type: 'button',
            className: 'sb-icon-btn',
            'data-role': 'open-sidepanel',
            title: '在浏览器侧边栏中零遮挡查看',
            onClick: () => {
              onOpenSidePanel();
            },
          },
          '侧边栏',
        )
      : null;

  const closeDrawerBtn = el(
    'button',
    {
      type: 'button',
      className: 'sb-icon-btn',
      'data-role': 'drawer-close',
      'aria-label': '关闭日志浮窗',
      title: '关闭日志浮窗',
      onClick: () => toggleDrawer(false, { userInitiated: true }),
    },
    '×',
  );

  const drawerHeaderEl = el(
    'div',
    { className: 'sb-drawer-header' },
    el(
      'div',
      { className: 'sb-drawer-title-wrap' },
      el('span', { className: 'sb-dot', 'aria-hidden': 'true' }),
      el('span', { className: 'sb-drawer-title' }, drawerTitle),
    ),
    el('div', { className: 'sb-drawer-controls' }, dockBtn, miniBtn, sidePanelBtn, closeDrawerBtn),
  );

  const drawerBodyEl = el('div', { className: 'sb-drawer-body' });
  const drawerEl = el(
    'div',
    { className: `sb-drawer dock-${dockPosition} size-${drawerSize}`, role: 'complementary', 'aria-label': drawerTitle },
    drawerHeaderEl,
    drawerBodyEl,
  );

  // 单行迷你动态条（Live Ticker）
  const tickerTextEl = el('span', { className: 'sb-ticker-text' }, '');
  const tickerMainBtn = el(
    'button',
    {
      type: 'button',
      className: 'sb-ticker-main',
      title: '点击展开日志浮窗',
      onClick: () => toggleDrawer(true, { userInitiated: true }),
    },
    el('span', { className: 'sb-ticker-dot', 'aria-hidden': 'true' }),
    tickerTextEl,
    el('span', { className: 'sb-ticker-open' }, '日志'),
  );
  const tickerCloseBtn = el(
    'button',
    {
      type: 'button',
      className: 'sb-ticker-close',
      'aria-label': '隐藏单行动态提示',
      title: '隐藏单行动态提示',
      onClick: () => {
        tickerDismissed = true;
        syncTickerClass();
      },
    },
    '×',
  );
  const tickerEl = el(
    'div',
    {
      className: `sb-ticker dock-${dockPosition} tone-neutral`,
      role: 'status',
    },
    tickerMainBtn,
    tickerCloseBtn,
  );

  const capsuleEl = el(
    'button',
    {
      type: 'button',
      className: 'sb-capsule',
      title: `展开${currentTitle}`,
      onClick: () => setCollapsed(false),
    },
    el('span', { className: 'sb-dot', 'aria-hidden': 'true' }),
    capsuleTitleEl,
    capsuleBadgeEl,
  );

  const handleEscapeKey = (ev) => {
    if (ev?.key === 'Escape' && drawerOpen) {
      toggleDrawer(false, { userInitiated: true });
    }
  };
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', handleEscapeKey);
  }

  shadow.append(shellEl, drawerEl, tickerEl, capsuleEl);
  (document.documentElement || document.body).append(host);

  function syncShellClass() {
    shellEl.className = [
      'sb-shell',
      barPosition === 'bottom' ? 'pos-bottom' : '',
      isCollapsed ? 'is-collapsed' : '',
    ]
      .filter(Boolean)
      .join(' ');
    capsuleEl.className = [
      'sb-capsule',
      barPosition === 'bottom' ? 'pos-bottom' : '',
      isCollapsed ? 'is-visible' : '',
    ]
      .filter(Boolean)
      .join(' ');
    posToggleBtn.textContent = barPosition === 'bottom' ? '置顶' : '置底';
    posToggleBtn.title =
      barPosition === 'bottom'
        ? '将悬浮条移回页面顶部'
        : '将悬浮条移至页面底部（避免遮挡顶栏）';
  }

  function syncDrawerClass() {
    drawerEl.className = [
      'sb-drawer',
      `dock-${dockPosition}`,
      `size-${drawerSize}`,
      barPosition === 'bottom' ? 'bar-pos-bottom' : '',
      drawerOpen ? 'is-open' : '',
    ]
      .filter(Boolean)
      .join(' ');
    dockBtn.textContent = `停靠:${DOCK_LABELS[dockPosition]}`;
  }

  function syncTickerClass() {
    const visible = Boolean(tickerText && !drawerOpen && !tickerDismissed);
    tickerEl.className = [
      'sb-ticker',
      `dock-${dockPosition}`,
      `tone-${tickerTone}`,
      barPosition === 'bottom' ? 'bar-pos-bottom' : '',
      visible ? 'is-visible' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  // 读取持久化的停靠角与顶条上下停靠偏好
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
      chrome.storage.local.get([DOCK_STORAGE_KEY, BAR_POS_STORAGE_KEY], (res) => {
        const saved = res?.[DOCK_STORAGE_KEY];
        if (saved && VALID_DOCKS.includes(saved)) {
          dockPosition = saved;
        }
        const savedBarPos = res?.[BAR_POS_STORAGE_KEY];
        if (savedBarPos && VALID_BAR_POSITIONS.has(savedBarPos)) {
          barPosition = savedBarPos;
        }
        syncShellClass();
        syncDrawerClass();
        syncTickerClass();
      });
    }
  } catch {
    // 非扩展测试环境静默忽略
  }

  function setTitle(text) {
    const next = String(text ?? '');
    currentTitle = next;
    titleEl.textContent = next;
    titleEl.title = next;
    barEl.setAttribute('aria-label', next);
    capsuleTitleEl.textContent = next;
    capsuleEl.title = `展开${next}`;
    if (!badgeEl.textContent) {
      capsuleBadgeEl.textContent = next;
    }
  }

  function setBadge(text, tone = currentTone) {
    currentTone = normalizeTone(tone);
    const label = String(text ?? '');
    badgeEl.textContent = label;
    badgeEl.title = label;
    badgeEl.className = `sb-badge tone-${currentTone}`;
    badgeEl.style.display = label ? 'inline-flex' : 'none';

    capsuleBadgeEl.textContent = label || currentTitle;
    capsuleBadgeEl.className = `sb-badge tone-${currentTone}`;
  }

  function setMidContent(...nodes) {
    clearNode(midEl);
    appendNodes(midEl, nodes);
  }

  function setActions(...nodes) {
    clearNode(actionsEl);
    appendNodes(actionsEl, nodes);
  }

  function setDrawerContent(...nodes) {
    clearNode(drawerBodyEl);
    appendNodes(drawerBodyEl, nodes);
  }

  function setDockPosition(pos, { persist = false } = {}) {
    dockPosition = normalizeDock(pos);
    syncDrawerClass();
    syncTickerClass();
    if (persist) {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
          chrome.storage.local.set({ [DOCK_STORAGE_KEY]: dockPosition });
        }
      } catch {
        // ignore
      }
    }
    return dockPosition;
  }

  function setDrawerSize(size) {
    drawerSize = normalizeSize(size);
    syncDrawerClass();
    return drawerSize;
  }

  function toggleDrawer(open, { userInitiated = false, force = false } = {}) {
    const targetOpen = typeof open === 'boolean' ? open : !drawerOpen;
    if (targetOpen && userClosedDrawer && !userInitiated && !force) {
      return drawerOpen;
    }
    if (!targetOpen && userInitiated) {
      userClosedDrawer = true;
    } else if (targetOpen && (userInitiated || force)) {
      userClosedDrawer = false;
    }

    const prev = drawerOpen;
    drawerOpen = targetOpen;
    if (drawerOpen && alertCount > 0) {
      alertCount = 0;
    }
    syncDrawerClass();
    syncTickerClass();
    if (prev !== drawerOpen && typeof onDrawerChange === 'function') {
      onDrawerChange(drawerOpen);
    }
    return drawerOpen;
  }

  function isDrawerOpen() {
    return drawerOpen;
  }

  function setLiveTicker(text, tone = 'neutral') {
    const clean = String(text ?? '').trim();
    if (!clean) {
      clearLiveTicker();
      return;
    }
    tickerText = clean;
    tickerTone = normalizeTone(tone);
    // 出现新的告警/错误或状态切换时重新唤醒单行动态提示
    if (tickerTone === 'warn' || tickerTone === 'danger') {
      tickerDismissed = false;
    }
    tickerTextEl.textContent = tickerText;
    tickerTextEl.title = tickerText;
    syncTickerClass();
  }

  function clearLiveTicker() {
    tickerText = '';
    tickerDismissed = false;
    tickerTextEl.textContent = '';
    tickerTextEl.title = '';
    syncTickerClass();
  }

  function setAlertCount(count) {
    alertCount = Math.max(0, Number(count) || 0);
    return alertCount;
  }

  function incrementAlertCount() {
    if (drawerOpen) return alertCount;
    alertCount += 1;
    return alertCount;
  }

  function clearAlertCount() {
    alertCount = 0;
    return 0;
  }

  function getAlertCount() {
    return alertCount;
  }

  function setBarPosition(pos, { persist = false } = {}) {
    barPosition = normalizeBarPosition(pos);
    syncShellClass();
    syncDrawerClass();
    syncTickerClass();
    if (persist) {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
          chrome.storage.local.set({ [BAR_POS_STORAGE_KEY]: barPosition });
        }
      } catch {
        // ignore
      }
    }
    return barPosition;
  }

  function toggleBarPosition({ persist = true } = {}) {
    return setBarPosition(barPosition === 'bottom' ? 'top' : 'bottom', { persist });
  }

  function getBarPosition() {
    return barPosition;
  }

  function setCollapsed(collapsed) {
    const next = Boolean(collapsed);
    if (next === isCollapsed) return isCollapsed;
    isCollapsed = next;
    syncShellClass();
    if (isCollapsed && drawerOpen) {
      toggleDrawer(false);
    }
    if (typeof onCollapseChange === 'function') {
      onCollapseChange(isCollapsed);
    }
    return isCollapsed;
  }

  function destroy() {
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('keydown', handleEscapeKey);
    }
    host.remove();
  }

  return {
    host,
    shadow,
    barEl,
    drawerEl,
    drawerBodyEl,
    tickerEl,
    setTitle,
    setBadge,
    setMidContent,
    setActions,
    setDrawerContent,
    toggleDrawer,
    isDrawerOpen,
    setDockPosition,
    setDrawerSize,
    setLiveTicker,
    clearLiveTicker,
    setAlertCount,
    incrementAlertCount,
    clearAlertCount,
    getAlertCount,
    setBarPosition,
    toggleBarPosition,
    getBarPosition,
    setCollapsed,
    destroy,
  };
}
