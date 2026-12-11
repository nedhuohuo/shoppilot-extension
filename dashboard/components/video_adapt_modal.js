/**
 * 单视频模板适配工作台弹窗（零 innerHTML，纯 el() 构建）
 *
 * 视觉架构（双栏 Studio 布局）：
 * - 左栏（深色暗房预览区）：实时切换 9:16 / 1:1 / 3:4 / 16:9 画框比例与填充模式预览 + 源视频规格体检条；
 * - 右栏（清爽参数检查器）：
 *   1. 目标视频位多选卡片（一源多出：商品讲解视频 9:16 + 商品视频 1:1/3:4/16:9 + 商详视频 16:9）；
 *   2. 画面适配 4 联图示卡片（高斯模糊 / 居中裁切 / 纯白留白 / 纯黑留白）；
 *   3. 紧凑单行时长裁剪条（超 60s 一键截 59s，不足 10s 自动循环/慢放策略）。
 */

import { clearNode, el } from '../../shared/dom_primitives.js';
import { svgIcon } from '../../shared/icons.js';
import { attachLocalMediaFallback, getCachedLocalMediaUrl } from './media_lightbox.js';

export const VIDEO_TEMPLATE_DEFS = Object.freeze({
  pdd_main_1x1: {
    template_id: 'pdd_main_1x1',
    slot: 'pdd_main',
    ratio: '1:1',
    shortLabel: '1:1 方屏',
    resolution: '1080×1080',
    minSec: 1,
    maxSec: 60,
    defaultRole: 'video',
  },
  pdd_main_3x4: {
    template_id: 'pdd_main_3x4',
    slot: 'pdd_main',
    ratio: '3:4',
    shortLabel: '3:4 竖屏',
    resolution: '1080×1440',
    minSec: 1,
    maxSec: 60,
    defaultRole: 'video',
  },
  pdd_main_16x9: {
    template_id: 'pdd_main_16x9',
    slot: 'pdd_main',
    ratio: '16:9',
    shortLabel: '16:9 横屏',
    resolution: '1920×1080',
    minSec: 1,
    maxSec: 60,
    defaultRole: 'video',
  },
  pdd_explain_9x16: {
    template_id: 'pdd_explain_9x16',
    slot: 'pdd_explain',
    ratio: '9:16',
    shortLabel: '9:16 竖屏',
    resolution: '1080×1920',
    minSec: 10,
    maxSec: 300,
    defaultRole: 'video_explain',
  },
  pdd_detail_16x9: {
    template_id: 'pdd_detail_16x9',
    slot: 'pdd_detail',
    ratio: '16:9',
    shortLabel: '16:9 横屏',
    resolution: '1920×1080',
    minSec: 1,
    maxSec: 180,
    defaultRole: 'supplement',
  },
});

const FIT_MODE_OPTIONS = [
  { key: 'blur', label: '模糊背景', desc: '保留完整产品画面，四周柔和模糊填充（推荐）' },
  { key: 'crop', label: '居中裁切', desc: '放大居中铺满画框，无留白' },
  { key: 'white', label: '纯白留白', desc: '保留完整画面，四周纯白填充' },
  { key: 'black', label: '纯黑留白', desc: '保留完整画面，四周纯黑填充' },
];

const SHORT_STRATEGY_OPTIONS = [
  { key: 'loop', label: '自动循环拼接至 ≥10s（推荐）' },
  { key: 'slow', label: '平滑慢放至 10.5s' },
  { key: 'none', label: '保持原时长（可能被拼多多过滤）' },
];

const RATIO_RESOLUTION = Object.freeze({
  '9:16': '1080×1920',
  '1:1': '1080×1080',
  '3:4': '1080×1440',
  '16:9': '1920×1080',
});

function formatDuration(sec) {
  const num = Number(sec);
  if (!Number.isFinite(num) || num <= 0) return '时长未知';
  if (num < 60) return `${num.toFixed(1).replace(/\.0$/, '')}s`;
  const mins = Math.floor(num / 60);
  const rem = Math.round(num % 60);
  return `${mins}分${rem > 0 ? `${rem}秒` : ''}`;
}

function getPreviewAspectStyle(ratio) {
  if (ratio === '9:16') return { aspectRatio: '9 / 16', width: '176px' };
  if (ratio === '3:4') return { aspectRatio: '3 / 4', width: '220px' };
  if (ratio === '16:9') return { aspectRatio: '16 / 9', width: '304px' };
  return { aspectRatio: '1 / 1', width: '248px' };
}

/**
 * 打开单视频模板适配工作台弹窗。
 */
export function openVideoAdaptModal({
  asset,
  loadLocalMediaUrl = null,
  onSubmit,
  mountTarget = null,
} = {}) {
  if (!asset) return null;

  const doc = typeof document !== 'undefined' ? document : null;
  const comp = asset.video_compliance || {};
  const srcDur = Number(asset.duration_sec ?? comp.duration_sec) || 0;
  const srcRatio = String(comp.ratio_label || '');
  const mainOk = Boolean(comp.pdd_main?.ok);
  const explainOk = Boolean(comp.pdd_explain?.ok);

  let enableMain = true;
  let enableExplain = true;
  let enableDetail = false;
  let replaceExisting = false;
  if (asset.role === 'video') {
    enableMain = !mainOk;
    enableExplain = true;
    replaceExisting = !mainOk;
  } else if (asset.role === 'video_explain') {
    enableMain = true;
    enableExplain = !explainOk;
    replaceExisting = !explainOk;
  }

  let mainTemplateId =
    srcRatio === '3:4' ? 'pdd_main_3x4' : srcRatio === '16:9' ? 'pdd_main_16x9' : 'pdd_main_1x1';
  let fitMode = 'blur';
  let shortStrategy = 'loop';
  let startSec = '0';
  let endSec = srcDur > 0 ? String(Number(srcDur.toFixed(1))) : '';
  let previewRatio = enableExplain ? '9:16' : VIDEO_TEMPLATE_DEFS[mainTemplateId].ratio;
  let submitting = false;
  let errorText = '';
  let closed = false;

  const backdrop = el('div', {
    className: 'dash-modal-backdrop vadapt-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': `适配视频 ${asset.filename}`,
  });

  const resolvedUrl = getCachedLocalMediaUrl(asset.sha256) || asset.preview_url || '';
  const previewVideoEl = el('video', {
    ...(resolvedUrl ? { src: resolvedUrl } : {}),
    controls: true,
    playsinline: true,
    preload: 'metadata',
    className: 'vadapt-preview-video',
  });
  attachLocalMediaFallback(previewVideoEl, {
    url: resolvedUrl,
    sha256: asset.sha256 || '',
    loadLocalMediaUrl,
  });

  const close = () => {
    if (closed || submitting) return;
    closed = true;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('keydown', onKeyDown, true);
    }
    backdrop.remove?.();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault?.();
      close();
    }
  };

  function collectTargets() {
    const startVal = startSec.trim() !== '' && Number.isFinite(Number(startSec)) ? Math.max(0, Number(startSec)) : null;
    const endVal = endSec.trim() !== '' && Number.isFinite(Number(endSec)) ? Math.max(0, Number(endSec)) : null;
    const targets = [];
    if (enableMain) {
      targets.push({
        template_id: mainTemplateId,
        target_role: 'video',
        fit_mode: fitMode,
        start_sec: startVal,
        end_sec: endVal,
        short_strategy: shortStrategy,
        replace_target_role: replaceExisting,
      });
    }
    if (enableExplain) {
      targets.push({
        template_id: 'pdd_explain_9x16',
        target_role: 'video_explain',
        fit_mode: fitMode,
        start_sec: startVal,
        end_sec: endVal,
        short_strategy: shortStrategy,
        replace_target_role: replaceExisting,
      });
    }
    if (enableDetail) {
      targets.push({
        template_id: 'pdd_detail_16x9',
        target_role: 'supplement',
        fit_mode: fitMode,
        start_sec: startVal,
        end_sec: endVal,
        short_strategy: shortStrategy,
        replace_target_role: false,
      });
    }
    return targets;
  }

  async function handleConfirm() {
    if (submitting) return;
    const targets = collectTargets();
    if (targets.length === 0) {
      errorText = '请至少勾选 1 个目标视频位模板';
      render();
      return;
    }
    submitting = true;
    errorText = '';
    render();
    try {
      await onSubmit?.({ asset_id: asset.asset_id, targets });
      submitting = false;
      close();
    } catch (err) {
      submitting = false;
      errorText = `视频适配失败：${err?.message || String(err)}`;
      render();
    }
  }

  function renderCheckIndicator(checked) {
    return el(
      'span',
      { className: `vadapt-check-dot ${checked ? 'is-checked' : ''}`, 'aria-hidden': 'true' },
      checked ? svgIcon('check', { size: 12 }) : null,
    );
  }

  function render() {
    clearNode(backdrop);
    const targets = collectTargets();
    const effectiveClipDur = (() => {
      const s = Number(startSec) || 0;
      const e = endSec.trim() !== '' && Number(endSec) > s ? Number(endSec) : srcDur;
      return e > s ? e - s : srcDur;
    })();
    const needsShortFix = enableExplain && effectiveClipDur > 0 && effectiveClipDur < 10;
    const overMainCap = enableMain && effectiveClipDur > 60;

    previewVideoEl.className = `vadapt-preview-video is-fit-${fitMode}`;

    const frameStyle = getPreviewAspectStyle(previewRatio);
    const specParts = [];
    if (asset.width && asset.height) specParts.push(`${asset.width}×${asset.height}`);
    if (srcRatio) specParts.push(srcRatio);
    if (srcDur > 0) specParts.push(formatDuration(srcDur));

    const modalEl = el(
      'div',
      {
        className: 'dash-modal vadapt-modal',
        onClick: (e) => e.stopPropagation?.(),
      },
      // 顶栏（复用标准业务弹窗头部体系）
      el(
        'div',
        { className: 'dash-modal-header vadapt-header' },
        el(
          'div',
          { className: 'vadapt-title-wrap' },
          el('h3', { className: 'dash-modal-heading' }, '视频模板适配'),
          el(
            'div',
            { className: 'dash-modal-subtitle vadapt-subtitle-row' },
            el('span', { className: 'dash-mono vadapt-filename', title: asset.filename }, asset.filename),
            specParts.length > 0 ? el('span', { className: 'vadapt-subtitle-sep' }, '·') : null,
            specParts.length > 0 ? el('span', { className: 'dash-mono' }, specParts.join(' / ')) : null,
          ),
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-modal-close-btn',
            disabled: submitting,
            'aria-label': '关闭视频适配弹窗',
            title: '关闭',
            onClick: close,
          },
          '×',
        ),
      ),
      // 主体双栏 Studio 布局
      el(
        'div',
        { className: 'vadapt-studio' },
        // 左栏：深色影棚实时预览
        el(
          'div',
          { className: 'vadapt-preview-pane' },
          el(
            'div',
            { className: 'vadapt-preview-topbar' },
            el(
              'div',
              { className: 'vadapt-seg-group', role: 'tablist', 'aria-label': '画框比例预览' },
              ...['9:16', '1:1', '3:4', '16:9'].map((r) =>
                el(
                  'button',
                  {
                    type: 'button',
                    role: 'tab',
                    'aria-selected': previewRatio === r ? 'true' : 'false',
                    className: `vadapt-seg-btn ${previewRatio === r ? 'is-active' : ''}`,
                    onClick: () => {
                      previewRatio = r;
                      render();
                    },
                  },
                  r,
                ),
              ),
            ),
            el(
              'span',
              { className: 'vadapt-stage-res dash-mono' },
              RATIO_RESOLUTION[previewRatio] || '1080×1920',
            ),
          ),
          el(
            'div',
            { className: 'vadapt-stage' },
            el('div', { className: `vadapt-frame is-fit-${fitMode}`, style: frameStyle }, previewVideoEl),
          ),
          el(
            'div',
            { className: 'vadapt-telemetry' },
            el(
              'span',
              { className: `vadapt-status-pill ${mainOk ? 'is-ok' : 'is-warn'}` },
              svgIcon(mainOk ? 'check' : 'alert', { size: 12 }),
              el('span', null, mainOk ? '商品视频已合规' : `商品视频 · ${comp.pdd_main?.issues?.[0] || '需适配'}`),
            ),
            el(
              'span',
              { className: `vadapt-status-pill ${explainOk ? 'is-ok' : 'is-warn'}` },
              svgIcon(explainOk ? 'check' : 'alert', { size: 12 }),
              el('span', null, explainOk ? '讲解视频已合规' : `讲解视频 · ${comp.pdd_explain?.issues?.[0] || '需 9:16'}`),
            ),
          ),
        ),
        // 右栏：结构化参数检查器
        el(
          'div',
          { className: 'vadapt-inspector' },
          // 区块 1：输出槽位多选
          el(
            'div',
            { className: 'vadapt-section' },
            el(
              'div',
              { className: 'vadapt-section-head' },
              el('span', { className: 'vadapt-section-title' }, '输出目标视频位'),
              el('span', { className: 'vadapt-section-hint' }, '可多选，一源多出并自动写入对应槽位'),
            ),
            el(
              'div',
              { className: 'vadapt-slot-list' },
              // 槽位 1：商品讲解视频
              el(
                'label',
                { className: `vadapt-slot-card ${enableExplain ? 'is-selected' : ''}` },
                el('input', {
                  type: 'checkbox',
                  className: 'vadapt-sr-check',
                  checked: enableExplain,
                  disabled: submitting,
                  'data-vadapt-slot': 'video_explain',
                  onChange: (e) => {
                    enableExplain = Boolean(e.target.checked);
                    if (enableExplain) previewRatio = '9:16';
                    render();
                  },
                }),
                renderCheckIndicator(enableExplain),
                el(
                  'div',
                  { className: 'vadapt-slot-main' },
                  el(
                    'div',
                    { className: 'vadapt-slot-row' },
                    el('span', { className: 'vadapt-slot-name' }, '商品讲解视频'),
                    el('span', { className: 'vadapt-slot-badge is-emerald' }, '拼多多享流量'),
                    el('span', { className: 'vadapt-slot-spec dash-mono' }, '9:16 · 10s~5分'),
                  ),
                  el('div', { className: 'vadapt-slot-desc' }, '输出 1080×1920 竖屏 MP4，写入「商品讲解视频」槽位'),
                ),
              ),
              // 槽位 2：商品视频
              el(
                'div',
                { className: `vadapt-slot-card ${enableMain ? 'is-selected' : ''}` },
                el(
                  'label',
                  { className: 'vadapt-slot-trigger' },
                  el('input', {
                    type: 'checkbox',
                    className: 'vadapt-sr-check',
                    checked: enableMain,
                    disabled: submitting,
                    'data-vadapt-slot': 'video',
                    onChange: (e) => {
                      enableMain = Boolean(e.target.checked);
                      if (enableMain) previewRatio = VIDEO_TEMPLATE_DEFS[mainTemplateId].ratio;
                      render();
                    },
                  }),
                  renderCheckIndicator(enableMain),
                  el(
                    'div',
                    { className: 'vadapt-slot-main' },
                    el(
                      'div',
                      { className: 'vadapt-slot-row' },
                      el('span', { className: 'vadapt-slot-name' }, '商品视频'),
                      el('span', { className: 'vadapt-slot-badge' }, '轮播首位 · 三平台通用'),
                      el('span', { className: 'vadapt-slot-spec dash-mono' }, '≤60s'),
                    ),
                  ),
                ),
                el(
                  'div',
                  { className: 'vadapt-ratio-bar' },
                  ...['pdd_main_1x1', 'pdd_main_3x4', 'pdd_main_16x9'].map((tid) => {
                    const def = VIDEO_TEMPLATE_DEFS[tid];
                    const active = enableMain && mainTemplateId === tid;
                    return el(
                      'button',
                      {
                        type: 'button',
                        className: `vadapt-ratio-opt ${active ? 'is-active' : ''}`,
                        disabled: submitting,
                        onClick: (ev) => {
                          ev.preventDefault?.();
                          ev.stopPropagation?.();
                          mainTemplateId = tid;
                          enableMain = true;
                          previewRatio = def.ratio;
                          render();
                        },
                      },
                      el('span', { className: 'vadapt-ratio-title' }, def.shortLabel),
                      el('span', { className: 'vadapt-ratio-res dash-mono' }, def.resolution),
                    );
                  }),
                ),
              ),
              // 槽位 3：商详视频（紧凑单行）
              el(
                'label',
                { className: `vadapt-slot-card is-compact ${enableDetail ? 'is-selected' : ''}` },
                el('input', {
                  type: 'checkbox',
                  className: 'vadapt-sr-check',
                  checked: enableDetail,
                  disabled: submitting,
                  'data-vadapt-slot': 'supplement',
                  onChange: (e) => {
                    enableDetail = Boolean(e.target.checked);
                    if (enableDetail) previewRatio = '16:9';
                    render();
                  },
                }),
                renderCheckIndicator(enableDetail),
                el(
                  'div',
                  { className: 'vadapt-slot-main' },
                  el(
                    'div',
                    { className: 'vadapt-slot-row' },
                    el('span', { className: 'vadapt-slot-name' }, '商详视频'),
                    el('span', { className: 'vadapt-slot-badge' }, '可选 · 存至补充区'),
                    el('span', { className: 'vadapt-slot-spec dash-mono' }, '16:9 · ≤3分'),
                  ),
                ),
              ),
            ),
          ),
          // 区块 2：画面填充方式（4 联图示卡片）
          el(
            'div',
            { className: 'vadapt-section' },
            el(
              'div',
              { className: 'vadapt-section-head' },
              el('span', { className: 'vadapt-section-title' }, '画面填充方式'),
              el('span', { className: 'vadapt-section-hint' }, FIT_MODE_OPTIONS.find((o) => o.key === fitMode)?.desc || ''),
            ),
            el(
              'div',
              { className: 'vadapt-fit-row' },
              ...FIT_MODE_OPTIONS.map((opt) =>
                el(
                  'button',
                  {
                    type: 'button',
                    className: `vadapt-fit-card ${fitMode === opt.key ? 'is-active' : ''}`,
                    disabled: submitting,
                    title: opt.desc,
                    onClick: () => {
                      fitMode = opt.key;
                      render();
                    },
                  },
                  el(
                    'span',
                    { className: `vadapt-fit-glyph is-${opt.key}`, 'aria-hidden': 'true' },
                    el('span', { className: 'vadapt-fit-inner' }),
                  ),
                  el('span', { className: 'vadapt-fit-label' }, opt.label),
                ),
              ),
            ),
          ),
          // 区块 3：时长裁剪
          el(
            'div',
            { className: 'vadapt-section' },
            el(
              'div',
              { className: 'vadapt-section-head' },
              el('span', { className: 'vadapt-section-title' }, '时长范围'),
              effectiveClipDur > 0
                ? el('span', { className: 'vadapt-dur-pill dash-mono' }, `截取 ${formatDuration(effectiveClipDur)}`)
                : null,
            ),
            el(
              'div',
              { className: 'vadapt-trim-bar' },
              el(
                'label',
                { className: 'vadapt-trim-field' },
                el('span', { className: 'vadapt-trim-lbl' }, '起始'),
                el('input', {
                  type: 'number',
                  className: 'dash-input vadapt-num-input',
                  min: '0',
                  step: '0.5',
                  value: startSec,
                  disabled: submitting,
                  'aria-label': '起始秒数',
                  onInput: (e) => {
                    startSec = e.target.value;
                  },
                }),
                el('span', { className: 'vadapt-trim-unit' }, 's'),
              ),
              el('span', { className: 'vadapt-trim-arrow' }, '→'),
              el(
                'label',
                { className: 'vadapt-trim-field' },
                el('span', { className: 'vadapt-trim-lbl' }, '结束'),
                el('input', {
                  type: 'number',
                  className: 'dash-input vadapt-num-input',
                  min: '0',
                  step: '0.5',
                  placeholder: srcDur > 0 ? String(srcDur) : '结尾',
                  value: endSec,
                  disabled: submitting,
                  'aria-label': '结束秒数',
                  onInput: (e) => {
                    endSec = e.target.value;
                  },
                }),
                el('span', { className: 'vadapt-trim-unit' }, 's'),
              ),
              overMainCap
                ? el(
                    'button',
                    {
                      type: 'button',
                      className: 'dash-btn dash-btn-sm',
                      disabled: submitting,
                      onClick: () => {
                        const s = Math.max(0, Number(startSec) || 0);
                        endSec = String(Number((s + 59).toFixed(1)));
                        render();
                      },
                    },
                    '截前 59s',
                  )
                : null,
            ),
            overMainCap
              ? el(
                  'div',
                  { className: 'vadapt-tip is-warn' },
                  '超过 60s 时，商品视频将自动截断至 59.5s 确保合规，讲解视频不受 60s 限制。',
                )
              : null,
            needsShortFix
              ? el(
                  'div',
                  { className: 'vadapt-short-box' },
                  el('div', { className: 'vadapt-tip is-warn' }, `当前仅 ${effectiveClipDur.toFixed(1)}s，低于讲解视频 10s 下限，请选择补足方式：`),
                  el(
                    'select',
                    {
                      className: 'dash-select',
                      value: shortStrategy,
                      disabled: submitting,
                      'aria-label': '短时长补足策略',
                      onChange: (e) => {
                        shortStrategy = e.target.value;
                      },
                    },
                    ...SHORT_STRATEGY_OPTIONS.map((o) =>
                      el('option', { value: o.key, selected: shortStrategy === o.key }, o.label),
                    ),
                  ),
                )
              : null,
          ),
          errorText ? el('div', { className: 'dash-notice err' }, errorText) : null,
        ),
      ),
      // 底部操作栏（复用标准 .dash-modal-footer）
      el(
        'div',
        { className: 'dash-modal-footer vadapt-footer' },
        el(
          'label',
          { className: 'vadapt-replace-check' },
          el('input', {
            type: 'checkbox',
            checked: replaceExisting,
            disabled: submitting,
            onChange: (e) => {
              replaceExisting = Boolean(e.target.checked);
            },
          }),
          el('span', null, '替换目标槽位旧视频（旧视频自动备份留档）'),
        ),
        el(
          'div',
          { className: 'vadapt-footer-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn',
              disabled: submitting,
              onClick: close,
            },
            '取消',
          ),
          el(
            'button',
            {
              type: 'button',
              className: `dash-btn dash-btn-primary vadapt-submit-btn ${submitting ? 'is-loading' : ''}`,
              'data-vadapt-submit': 'true',
              disabled: submitting || targets.length === 0,
              onClick: () => void handleConfirm(),
            },
            svgIcon('sparkles', { size: 14 }),
            el('span', null, submitting ? '转码生成中，请稍候...' : `生成并写入槽位 (${targets.length})`),
          ),
        ),
      ),
    );

    backdrop.appendChild(modalEl);
  }

  backdrop.addEventListener?.('click', close);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('keydown', onKeyDown, true);
  }

  render();
  const host = mountTarget || (doc ? doc.body : null);
  host?.appendChild?.(backdrop);

  return {
    element: backdrop,
    close,
  };
}
