/**
 * 通用图片放大查看 & 视频播放灯箱组件（零 innerHTML，纯 el() 构建）
 *
 * - 支持多图/视频组左右切换（← / → / 点击箭头）、ESC 或点击遮罩关闭；
 * - 若远端 source_url 缺失或失效，自动通过 loadLocalMediaUrl(sha256) 从本地桥接加载 blob URL 播放/预览。
 */

import { clearNode, el } from '../../shared/dom_primitives.js';
import { svgIcon } from '../../shared/icons.js';
import { downloadMediaAsset } from '../../shared/media_download.js';

const resolvedLocalMediaCache = new Map();

export function getCachedLocalMediaUrl(sha256) {
  const key = String(sha256 || '').trim();
  if (!key) return '';
  return resolvedLocalMediaCache.get(key) || '';
}

/**
 * 为 <img> 或 <video> 挂载本地桥接 blob URL 兜底加载。
 */
export function attachLocalMediaFallback(mediaEl, { url = '', sha256 = '', loadLocalMediaUrl = null } = {}) {
  if (!mediaEl || !sha256 || typeof loadLocalMediaUrl !== 'function') return;
  const key = String(sha256 || '').trim();
  let triedLocal = false;

  const loadLocal = async () => {
    if (triedLocal) return;
    triedLocal = true;
    try {
      const blobUrl = await loadLocalMediaUrl(key);
      if (blobUrl) {
        resolvedLocalMediaCache.set(key, blobUrl);
        if (mediaEl.src !== blobUrl) {
          mediaEl.src = blobUrl;
          if (typeof mediaEl.load === 'function') {
            mediaEl.load();
          }
        }
      }
    } catch {
      // 忽略本地加载失败，保留占位状态
    }
  };

  const cached = resolvedLocalMediaCache.get(key);
  if (cached) {
    if (mediaEl.src !== cached) {
      mediaEl.src = cached;
    }
    return;
  }

  if (!url) {
    void loadLocal();
  } else {
    mediaEl.addEventListener?.('error', () => {
      void loadLocal();
    });
  }
}

/**
 * 打开全屏图片放大 / 视频播放灯箱。
 * @param {{
 *   items: Array<{ type?: 'image'|'video', url?: string, sha256?: string, title?: string, subtitle?: string }>,
 *   startIndex?: number,
 *   loadLocalMediaUrl?: (sha256: string) => Promise<string>,
 *   mountTarget?: HTMLElement,
 * }} options
 */
export function openMediaLightbox({
  items = [],
  startIndex = 0,
  loadLocalMediaUrl = null,
  mountTarget = null,
} = {}) {
  const normalized = (Array.isArray(items) ? items : []).filter((it) => it && typeof it === 'object');
  if (normalized.length === 0) return null;

  let currentIndex = Math.max(0, Math.min(Number(startIndex) || 0, normalized.length - 1));
  const doc = typeof document !== 'undefined' ? document : null;
  const prevFocus = doc?.activeElement || null;
  const hasBodyStyle = Boolean(doc?.body && doc.body.style);
  const prevBodyOverflow = hasBodyStyle ? doc.body.style.overflow : '';
  if (hasBodyStyle) {
    doc.body.style.overflow = 'hidden';
  }
  let closed = false;
  let downloadResetTimer = null;

  const backdrop = el('div', {
    className: 'media-lb-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': '媒体大图预览',
  });

  function close() {
    if (closed) return;
    closed = true;
    if (downloadResetTimer) {
      clearTimeout(downloadResetTimer);
      downloadResetTimer = null;
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('keydown', onKeyDown, true);
    }
    if (hasBodyStyle) {
      doc.body.style.overflow = prevBodyOverflow;
    }
    backdrop.remove?.();
    if (prevFocus && typeof prevFocus.focus === 'function') {
      try {
        prevFocus.focus();
      } catch {
        // ignore focus restore failures
      }
    }
  }

  function goTo(nextIdx) {
    if (normalized.length <= 1) return;
    currentIndex = (nextIdx + normalized.length) % normalized.length;
    renderCurrent();
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      e.preventDefault?.();
      e.stopImmediatePropagation?.();
      close();
    } else if (e.key === 'ArrowLeft') {
      goTo(currentIndex - 1);
    } else if (e.key === 'ArrowRight') {
      goTo(currentIndex + 1);
    }
  }

  function renderCurrent() {
    clearNode(backdrop);
    const item = normalized[currentIndex];
    const isVideo = item.type === 'video';
    const url = String(item.url || '').trim();
    const derivedFilename = (() => {
      const explicit = String(item.filename || '').trim();
      if (explicit) return explicit;
      const titleText = String(item.title || '').trim();
      if (!titleText) return '';
      const parts = titleText.split('·').map((s) => s.trim()).filter(Boolean);
      return parts.length > 0 ? parts[parts.length - 1] : titleText;
    })();
    const canDownload = Boolean(item.sha256 || url);
    let downloading = false;
    const downloadLabelEl = el('span', null, '下载');
    const downloadBtn = canDownload
      ? el(
          'button',
          {
            type: 'button',
            className: 'media-lb-download',
            'aria-label': `下载 ${derivedFilename || (isVideo ? '视频' : '图片')}`,
            title: isVideo ? '下载当前视频原件' : '下载当前图片原件',
            onClick: async (e) => {
              e?.stopPropagation?.();
              if (downloading) return;
              downloading = true;
              downloadBtn.disabled = true;
              downloadLabelEl.textContent = '下载中...';
              try {
                await downloadMediaAsset({
                  filename: derivedFilename,
                  sha256: item.sha256 || '',
                  url,
                  type: isVideo ? 'video' : 'image',
                  loadLocalMediaUrl,
                  getCachedUrl: getCachedLocalMediaUrl,
                });
                downloadLabelEl.textContent = '已下载';
                if (downloadResetTimer) clearTimeout(downloadResetTimer);
                downloadResetTimer = setTimeout(() => {
                  downloadResetTimer = null;
                  if (!closed) downloadLabelEl.textContent = '下载';
                }, 1500);
                downloadResetTimer?.unref?.();
              } catch {
                downloadLabelEl.textContent = '下载失败';
                if (downloadResetTimer) clearTimeout(downloadResetTimer);
                downloadResetTimer = setTimeout(() => {
                  downloadResetTimer = null;
                  if (!closed) downloadLabelEl.textContent = '下载';
                }, 2000);
                downloadResetTimer?.unref?.();
              } finally {
                downloading = false;
                downloadBtn.disabled = false;
              }
            },
          },
          svgIcon('download', { size: 14 }),
          downloadLabelEl,
        )
      : null;

    let mediaNode;
    if (isVideo) {
      mediaNode = el('video', {
        className: 'media-lb-video',
        controls: true,
        autoplay: true,
        playsinline: true,
        preload: 'metadata',
        ...(url ? { src: url } : {}),
      });
    } else {
      mediaNode = el('img', {
        className: 'media-lb-img',
        alt: item.title || '图片预览',
        ...(url ? { src: url } : {}),
      });
    }
    attachLocalMediaFallback(mediaNode, {
      url,
      sha256: item.sha256 || '',
      loadLocalMediaUrl,
    });

    const card = el(
      'div',
      {
        className: 'media-lb-dialog',
        onClick: (e) => e.stopPropagation?.(),
      },
      el(
        'div',
        { className: 'media-lb-header' },
        el(
          'div',
          { className: 'media-lb-caption' },
          el('span', { className: 'media-lb-counter dash-mono' }, `${currentIndex + 1} / ${normalized.length}`),
          item.title ? el('span', { className: 'media-lb-title' }, item.title) : null,
          item.subtitle ? el('span', { className: 'media-lb-sub dash-mono' }, item.subtitle) : null,
        ),
        el(
          'div',
          { className: 'media-lb-actions' },
          downloadBtn,
          el(
            'button',
            {
              type: 'button',
              className: 'media-lb-close',
              'aria-label': '关闭预览',
              onClick: close,
            },
            '✕',
          ),
        ),
      ),
      el(
        'div',
        { className: 'media-lb-stage' },
        normalized.length > 1
          ? el(
              'button',
              {
                type: 'button',
                className: 'media-lb-nav is-prev',
                'aria-label': '上一项',
                onClick: () => goTo(currentIndex - 1),
              },
              '‹',
            )
          : null,
        mediaNode,
        normalized.length > 1
          ? el(
              'button',
              {
                type: 'button',
                className: 'media-lb-nav is-next',
                'aria-label': '下一项',
                onClick: () => goTo(currentIndex + 1),
              },
              '›',
            )
          : null,
      ),
    );

    backdrop.appendChild(card);
  }

  backdrop.addEventListener?.('click', close);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('keydown', onKeyDown, true);
  }

  renderCurrent();
  const host = mountTarget || (typeof document !== 'undefined' ? document.body : null);
  host?.appendChild?.(backdrop);

  return {
    element: backdrop,
    close,
    goTo,
    getIndex: () => currentIndex,
  };
}
