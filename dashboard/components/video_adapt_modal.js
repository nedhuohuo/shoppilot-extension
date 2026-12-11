/**
 * 单视频模板适配工作台弹窗（零 innerHTML，纯 el() 构建）
 *
 * 支持：
 * - 拼多多「商品视频（1:1 / 3:4 / 16:9，≤60s）」「商品讲解视频（9:16，10s~5分钟）」「商详视频（16:9，≤3分钟）」一键模板适配；
 * - 一源多出：单次勾选多个目标槽位，一次性生成各自完全合规的 H.264 MP4 并写入对应槽位；
 * - 实时画框比例预览（模糊背景填充 / 居中裁切填满 / 纯白留白 / 纯黑留白）；
 * - 时长裁剪（超 60s 默认自动截到前 59s）与短时长补足策略（不足 10s 自动循环或平滑慢放至 ≥10s）。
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
  { key: 'blur', label: '高斯模糊背景', desc: '完整保留产品画面，四周柔和模糊填充（推荐）' },
  { key: 'crop', label: '居中裁切填满', desc: '放大居中铺满画框，无留白' },
  { key: 'white', label: '纯白留白', desc: '保持完整画面，四周纯白填充' },
  { key: 'black', label: '纯黑留白', desc: '保持完整画面，四周纯黑填充' },
];

const SHORT_STRATEGY_OPTIONS = [
  { key: 'loop', label: '自动循环拼接至 ≥10s（推荐）' },
  { key: 'slow', label: '平滑慢放至 10.5s' },
  { key: 'none', label: '保持原时长（可能被拼多多过滤）' },
];

function formatDuration(sec) {
  const num = Number(sec);
  if (!Number.isFinite(num) || num <= 0) return '时长未知';
  if (num < 60) return `${num.toFixed(1).replace(/\.0$/, '')}s`;
  const mins = Math.floor(num / 60);
  const rem = Math.round(num % 60);
  return `${mins}分${rem > 0 ? `${rem}秒` : ''}`;
}

function getPreviewAspectStyle(ratio) {
  if (ratio === '9:16') return { aspectRatio: '9 / 16', maxWidth: '170px', width: '170px' };
  if (ratio === '3:4') return { aspectRatio: '3 / 4', maxWidth: '210px', width: '210px' };
  if (ratio === '16:9') return { aspectRatio: '16 / 9', maxWidth: '280px', width: '280px' };
  return { aspectRatio: '1 / 1', maxWidth: '230px', width: '230px' };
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

  // 智能预选：
  // - 若当前是「商品视频」且已合规，默认预选「商品讲解视频」实现一源多出；
  // - 若当前是「商品视频」但不合规，默认预选「商品视频」+「商品讲解视频」并勾选替换；
  // - 若当前是「商品讲解视频」且已合规，默认预选「商品视频」；
  // - 其他分区（留档/补充）默认同时预选「商品视频 + 商品讲解视频」。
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

    // 同步预览视频样式类，避免重建 <video> 元素导致闪烁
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
      el(
        'div',
        { className: 'vadapt-header' },
        el(
          'div',
          { className: 'vadapt-title-wrap' },
          el('h3', { className: 'dash-modal-title' }, '单视频模板适配（一源多出）'),
          el('span', { className: 'dash-muted vadapt-filename', title: asset.filename }, asset.filename),
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm',
            disabled: submitting,
            'aria-label': '关闭视频适配弹窗',
            onClick: close,
          },
          '关闭',
        ),
      ),
      el(
        'div',
        { className: 'vadapt-body' },
        // 左侧：原视频实时预览 + 合规体检
        el(
          'div',
          { className: 'vadapt-preview-col' },
          el(
            'div',
            { className: 'vadapt-preview-tabs' },
            ...['9:16', '1:1', '3:4', '16:9'].map((r) =>
              el(
                'button',
                {
                  type: 'button',
                  className: `vadapt-ratio-chip ${previewRatio === r ? 'is-active' : ''}`,
                  onClick: () => {
                    previewRatio = r;
                    render();
                  },
                },
                `预览 ${r}`,
              ),
            ),
          ),
          el(
            'div',
            { className: `vadapt-stage is-fit-${fitMode}` },
            el('div', { className: `vadapt-frame is-fit-${fitMode}`, style: frameStyle }, previewVideoEl),
          ),
          el(
            'div',
            { className: 'vadapt-meta-box' },
            el('div', { className: 'vadapt-meta-line dash-mono' }, specParts.join(' · ') || '源视频参数待探测'),
            el(
              'div',
              { className: 'vadapt-compliance-row' },
              el(
                'span',
                { className: `dash-tag ${mainOk ? 'tag-ok' : 'tag-warn'}` },
                mainOk ? '商品视频 ✓' : `商品视频 ⚠ ${comp.pdd_main?.issues?.[0] || '需适配'}`,
              ),
              el(
                'span',
                { className: `dash-tag ${explainOk ? 'tag-ok' : 'tag-warn'}` },
                explainOk ? '讲解视频 ✓' : `讲解视频 ⚠ ${comp.pdd_explain?.issues?.[0] || '需 9:16'}`,
              ),
            ),
          ),
        ),
        // 右侧：目标模板多选 + 画面模式 + 时长裁剪
        el(
          'div',
          { className: 'vadapt-config-col' },
          el(
            'div',
            { className: 'vadapt-section' },
            el('div', { className: 'vadapt-section-label' }, '1. 选择目标视频位（可多选，一键衍生多份合规视频）'),
            el(
              'div',
              { className: `vadapt-tpl-card ${enableExplain ? 'is-selected' : ''}` },
              el(
                'label',
                { className: 'vadapt-tpl-check' },
                el('input', {
                  type: 'checkbox',
                  checked: enableExplain,
                  disabled: submitting,
                  'data-vadapt-slot': 'video_explain',
                  onChange: (e) => {
                    enableExplain = Boolean(e.target.checked);
                    if (enableExplain) previewRatio = '9:16';
                    render();
                  },
                }),
                el(
                  'div',
                  { className: 'vadapt-tpl-info' },
                  el(
                    'div',
                    { className: 'vadapt-tpl-head' },
                    el('strong', null, '拼多多 · 商品讲解视频'),
                    el('span', { className: 'dash-tag tag-ok' }, '9:16 · 10秒~5分钟 · 享流量'),
                  ),
                  el('div', { className: 'dash-muted' }, '自动输出 1080×1920 H.264 MP4 并写入「商品讲解视频」槽位'),
                ),
              ),
            ),
            el(
              'div',
              { className: `vadapt-tpl-card ${enableMain ? 'is-selected' : ''}` },
              el(
                'label',
                { className: 'vadapt-tpl-check' },
                el('input', {
                  type: 'checkbox',
                  checked: enableMain,
                  disabled: submitting,
                  'data-vadapt-slot': 'video',
                  onChange: (e) => {
                    enableMain = Boolean(e.target.checked);
                    if (enableMain) previewRatio = VIDEO_TEMPLATE_DEFS[mainTemplateId].ratio;
                    render();
                  },
                }),
                el(
                  'div',
                  { className: 'vadapt-tpl-info' },
                  el(
                    'div',
                    { className: 'vadapt-tpl-head' },
                    el('strong', null, '拼多多 · 商品视频（主图轮播首位）'),
                    el('span', { className: 'dash-tag' }, '≤60秒 · 淘宝/京东通用'),
                  ),
                  el(
                    'div',
                    { className: 'vadapt-subratio-row' },
                    ...['pdd_main_1x1', 'pdd_main_3x4', 'pdd_main_16x9'].map((tid) => {
                      const def = VIDEO_TEMPLATE_DEFS[tid];
                      return el(
                        'button',
                        {
                          type: 'button',
                          className: `vadapt-subratio-btn ${mainTemplateId === tid ? 'is-active' : ''}`,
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
                        `${def.shortLabel} (${def.resolution})`,
                      );
                    }),
                  ),
                ),
              ),
            ),
            el(
              'div',
              { className: `vadapt-tpl-card is-compact ${enableDetail ? 'is-selected' : ''}` },
              el(
                'label',
                { className: 'vadapt-tpl-check' },
                el('input', {
                  type: 'checkbox',
                  checked: enableDetail,
                  disabled: submitting,
                  'data-vadapt-slot': 'supplement',
                  onChange: (e) => {
                    enableDetail = Boolean(e.target.checked);
                    if (enableDetail) previewRatio = '16:9';
                    render();
                  },
                }),
                el(
                  'div',
                  { className: 'vadapt-tpl-info' },
                  el(
                    'div',
                    { className: 'vadapt-tpl-head' },
                    el('strong', null, '拼多多 · 商详视频（可选，存至补充区）'),
                    el('span', { className: 'dash-tag' }, '16:9 · ≤3分钟'),
                  ),
                ),
              ),
            ),
          ),
          el(
            'div',
            { className: 'vadapt-section' },
            el('div', { className: 'vadapt-section-label' }, '2. 比例不一致时的画面适配方式'),
            el(
              'div',
              { className: 'vadapt-fit-grid' },
              ...FIT_MODE_OPTIONS.map((opt) =>
                el(
                  'button',
                  {
                    type: 'button',
                    className: `vadapt-fit-btn ${fitMode === opt.key ? 'is-active' : ''}`,
                    disabled: submitting,
                    title: opt.desc,
                    onClick: () => {
                      fitMode = opt.key;
                      render();
                    },
                  },
                  opt.label,
                ),
              ),
            ),
          ),
          el(
            'div',
            { className: 'vadapt-section' },
            el('div', { className: 'vadapt-section-label' }, '3. 时长裁剪与自动合规'),
            el(
              'div',
              { className: 'vadapt-trim-row' },
              el('span', { className: 'dash-muted' }, '起止秒数'),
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
              el('span', { className: 'dash-muted' }, '至'),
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
              el('span', { className: 'dash-muted' }, '秒'),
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
                    '一键截 59 秒',
                  )
                : null,
            ),
            overMainCap
              ? el(
                  'div',
                  { className: 'vadapt-tip is-warn' },
                  '当前片段超过 60 秒；生成「商品视频」时后端会自动截断至 59.5 秒确保合规，「讲解视频」不受 60 秒限制。',
                )
              : null,
            needsShortFix
              ? el(
                  'div',
                  { className: 'vadapt-short-box' },
                  el('div', { className: 'vadapt-tip is-warn' }, `当前片段仅 ${effectiveClipDur.toFixed(1)}s，低于拼多多讲解视频 10 秒下限，补足方式：`),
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
      el(
        'div',
        { className: 'vadapt-footer' },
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
          el('span', null, '替换目标槽位已有视频（旧视频自动备份至留档区，原件不丢失）'),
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
              className: 'dash-btn dash-btn-primary',
              'data-vadapt-submit': 'true',
              disabled: submitting || targets.length === 0,
              onClick: () => void handleConfirm(),
            },
            svgIcon('sparkles', { size: 14 }),
            el('span', null, submitting ? '正在转码生成中（约 5~20 秒）...' : `一键生成并写入槽位 (${targets.length})`),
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
