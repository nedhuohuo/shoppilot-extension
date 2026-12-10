/**
 * 知识库安全阅读器、纯 DOM Markdown 渲染器与修订/元信息编辑器（零 innerHTML）。
 *
 * 安全约束：
 * - 严禁使用 innerHTML；全部标题、列表、表格、代码块、高亮片段与链接均经 el() 与文本节点构造；
 * - Markdown 链接仅放行 http:// 与 https:// 协议，拒绝 javascript:/data: 等不安全链接；
 * - PDF 与图片原件通过 Service Worker 拉取二进制转 Blob URL 展示，绝不暴露宿主机绝对路径。
 */

import { KB_CATEGORIES } from '../../shared/protocol.js';
import { appendChildren, clearNode, el, replaceChildrenStable } from '../../shared/dom_primitives.js';
import { svgIcon } from '../../shared/icons.js';
import { openMediaLightbox } from './media_lightbox.js';

export const DOC_TYPE_META = Object.freeze({
  markdown: { icon: 'MD', label: 'Markdown', short: 'MD', tone: 'md' },
  text: { icon: 'TXT', label: '纯文本 / CSV', short: 'TXT', tone: 'txt' },
  pdf: { icon: 'PDF', label: 'PDF 文档', short: 'PDF', tone: 'pdf' },
  docx: { icon: 'DOCX', label: 'Word 文档', short: 'DOCX', tone: 'docx' },
  xlsx: { icon: 'XLSX', label: 'Excel 表格', short: 'XLSX', tone: 'xlsx' },
  image: { icon: 'IMG', label: '图片素材', short: 'IMG', tone: 'img' },
});

export const INDEX_STATUS_META = Object.freeze({
  indexed: { tone: 'ok', label: '已建立检索索引' },
  no_text: { tone: 'muted', label: '无文本索引' },
  failed: { tone: 'err', label: '文本抽取失败' },
  pending: { tone: 'warn', label: '待索引' },
});

export function formatFileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function isSafeHttpUrl(rawUrl) {
  const clean = String(rawUrl || '').trim();
  return /^https?:\/\/[^\s]+$/i.test(clean);
}

/**
 * 将文本中的命中关键词拆分为纯文本节点 + <mark class="kb-mark">（零 innerHTML）。
 */
export function renderHighlightedText(text, terms = []) {
  const str = String(text || '');
  const cleanTerms = [...new Set((Array.isArray(terms) ? terms : []).map((t) => String(t || '').trim()).filter(Boolean))];
  if (!str || cleanTerms.length === 0) {
    return el('span', null, str);
  }
  const escaped = cleanTerms
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = str.split(re);
  const frag = el('span', null);
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 1) {
      frag.append(el('mark', { className: 'kb-mark' }, part));
    } else {
      frag.append(part);
    }
  }
  return frag;
}

/**
 * 解析行内 Markdown（行内代码、加粗、斜体、安全 HTTP 链接）为 DOM 子节点数组。
 */
function parseInlineNodes(text) {
  const src = String(text || '');
  const nodes = [];
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*|\[[^\]]+\]\([^)]+\))/g;
  let lastIdx = 0;
  let m;
  while ((m = tokenRe.exec(src)) !== null) {
    if (m.index > lastIdx) {
      nodes.push(src.slice(lastIdx, m.index));
    }
    const tok = m[0];
    if (tok.startsWith('`') && tok.endsWith('`')) {
      nodes.push(el('code', { className: 'kb-md-code' }, tok.slice(1, -1)));
    } else if (tok.startsWith('**') && tok.endsWith('**')) {
      nodes.push(el('strong', null, tok.slice(2, -2)));
    } else if (tok.startsWith('*') && tok.endsWith('*')) {
      nodes.push(el('em', null, tok.slice(1, -1)));
    } else if (tok.startsWith('[')) {
      const lm = tok.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (lm && isSafeHttpUrl(lm[2])) {
        nodes.push(
          el(
            'a',
            {
              href: lm[2].trim(),
              target: '_blank',
              rel: 'noopener noreferrer',
              className: 'kb-md-link',
            },
            lm[1],
          ),
        );
      } else {
        // 不安全协议（如 javascript:）强制退化为纯文本
        nodes.push(lm ? lm[1] : tok);
      }
    } else {
      nodes.push(tok);
    }
    lastIdx = tokenRe.lastIndex;
  }
  if (lastIdx < src.length) {
    nodes.push(src.slice(lastIdx));
  }
  return nodes;
}

function splitTableRow(line) {
  let clean = String(line || '').trim();
  if (clean.startsWith('|')) clean = clean.slice(1);
  if (clean.endsWith('|')) clean = clean.slice(0, -1);
  return clean.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim());
}

function isTableSeparatorLine(line) {
  const clean = String(line || '').trim();
  if (!clean.includes('|') || !clean.includes('-')) return false;
  const cells = splitTableRow(clean);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

/**
 * 纯 DOM 安全 Markdown 渲染器（支持标题、列表、引用、代码块、表格、分割线与安全行内格式）。
 */
export function renderSafeMarkdown(markdownText) {
  const container = el('div', { className: 'kb-md-body' });
  const normalized = String(markdownText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!normalized.trim()) {
    container.append(el('div', { className: 'dash-muted' }, '（正文为空）'));
    return container;
  }

  const lines = normalized.split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 1. 围栏代码块
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      container.append(
        el(
          'pre',
          { className: 'kb-md-pre', dataset: lang ? { lang } : {} },
          el('code', null, codeLines.join('\n')),
        ),
      );
      continue;
    }

    // 2. ATX 标题 (# ~ ####) 映射为 h3 ~ h6，避免与页面 h1 与阅读器标题 h2 冲突
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const tag = `h${Math.min(6, level + 2)}`;
      container.append(el(tag, { className: `kb-md-h${level}` }, ...parseInlineNodes(headingMatch[2])));
      i += 1;
      continue;
    }

    // 3. 分割线
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      container.append(el('hr', { className: 'kb-md-hr' }));
      i += 1;
      continue;
    }

    // 4. Markdown 表格
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headers = splitTableRow(trimmed);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().includes('|') && !lines[i].trim().startsWith('#')) {
        bodyRows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const tbl = el(
        'div',
        { className: 'kb-md-table-wrap' },
        el(
          'table',
          { className: 'dash-table dash-table-compact kb-md-table' },
          el(
            'thead',
            null,
            el('tr', null, ...headers.map((h) => el('th', null, ...parseInlineNodes(h)))),
          ),
          el(
            'tbody',
            null,
            ...bodyRows.map((row) =>
              el(
                'tr',
                null,
                ...headers.map((_, colIdx) => el('td', null, ...parseInlineNodes(row[colIdx] || ''))),
              ),
            ),
          ),
        ),
      );
      container.append(tbl);
      continue;
    }

    // 5. 引用块
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      container.append(el('blockquote', { className: 'kb-md-quote' }, ...parseInlineNodes(quoteLines.join(' '))));
      continue;
    }

    // 6. 无序列表
    if (/^[-*+]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
        i += 1;
      }
      container.append(
        el('ul', { className: 'kb-md-list' }, ...items.map((it) => el('li', null, ...parseInlineNodes(it)))),
      );
      continue;
    }

    // 7. 有序列表
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      container.append(
        el('ol', { className: 'kb-md-list' }, ...items.map((it) => el('li', null, ...parseInlineNodes(it)))),
      );
      continue;
    }

    // 8. 普通段落（合并连续非空普通行）
    const paraLines = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        cur.startsWith('```') ||
        cur.startsWith('>') ||
        /^(#{1,4})\s+/.test(cur) ||
        /^[-*+]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(cur) ||
        (cur.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    container.append(el('p', { className: 'kb-md-p' }, ...parseInlineNodes(paraLines.join(' '))));
  }

  return container;
}

function base64ToBlobUrl(base64, mimeType) {
  const clean = String(base64 || '').replace(/^data:[^;]+;base64,/, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType || 'application/octet-stream' });
  return URL.createObjectURL(blob);
}

/**
 * 渲染单篇知识库文档阅读器 / 编辑器 / 修订历史面板。
 */
export function renderKbReader({
  doc,
  partitions = [],
  highlightChunkId = '',
  highlightTerms = [],
  loadDocFile = null,
  loadDocText = null,
  onUpdateDoc = null,
  onOpenUploadRevision = null,
  onRollbackRevision = null,
  onMoveDoc = null,
  onTrashDoc = null,
  onRestoreDoc = null,
  onPurgeDoc = null,
  onQuickCreateMd = null,
  onQuickUploadFile = null,
  onOrganizeDify = null,
} = {}) {
  const wrap = el('div', { className: 'kb-reader' });
  if (!doc) {
    wrap.append(
      el(
        'div',
        { className: 'kb-empty-stage' },
        el('div', { className: 'kb-empty-icon', 'aria-hidden': 'true' }, 'KB'),
        el('div', { className: 'kb-empty-title' }, '选择左侧文档开始阅读，或沉淀新知识'),
        el(
          'div',
          { className: 'kb-empty-desc' },
          '支持在线撰写 Markdown，或直接上传 PDF、Word、Excel 与视觉图片，自动建立中文全文索引并支持只读引用式 AI 问答。',
        ),
        onQuickCreateMd || onQuickUploadFile
          ? el(
              'div',
              { className: 'kb-empty-actions' },
              onQuickCreateMd
                ? el(
                    'button',
                    { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => onQuickCreateMd() },
                    '＋ 新建 Markdown',
                  )
                : null,
              onQuickUploadFile
                ? el(
                    'button',
                    { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => onQuickUploadFile() },
                    svgIcon('send', { size: 13 }),
                    ' 上传 PDF / Word / Excel / 图片',
                  )
                : null,
            )
          : null,
      ),
    );
    return wrap;
  }

  let activeTab = highlightChunkId ? 'chunks' : 'content'; // 'content' | 'chunks' | 'revisions'
  let editMode = null; // null | 'content' | 'meta' | 'move'
  let busy = false;
  let actionBusy = ''; // '' | 'restore' | 'purge' | 'trash'
  let confirmPurge = false;
  let readerNotice = null;
  let previewFileUrl = '';
  let previewFileLoading = false;
  let previewFileError = '';
  let viewingRev = Number(doc.current_rev || 1);
  let viewingRevText = null; // null 表示使用 doc.text_content
  let viewingRevChunks = null;

  let editForm = null;
  let moveTargetPartitionId = doc.partition_id;

  const docType = doc.doc_type || 'markdown';
  const typeMeta = DOC_TYPE_META[docType] || DOC_TYPE_META.text;
  const idxMeta = INDEX_STATUS_META[doc.index_status] || INDEX_STATUS_META.pending;
  const isReadOnly = Boolean(doc.partition_read_only) || doc.status !== 'active';

  async function ensureBinaryPreview() {
    if (!loadDocFile || previewFileUrl || previewFileLoading) return;
    if (docType !== 'pdf' && docType !== 'image') return;
    previewFileLoading = true;
    previewFileError = '';
    draw();
    try {
      const file = await loadDocFile(doc.doc_id, viewingRev);
      if (file?.base64) {
        previewFileUrl = base64ToBlobUrl(file.base64, file.contentType || doc.mime_type);
      } else {
        previewFileError = '未获取到文件二进制内容';
      }
    } catch (err) {
      previewFileError = `加载原件失败：${err?.message || err}`;
    } finally {
      previewFileLoading = false;
      draw();
    }
  }

  async function triggerDownload(revNum = viewingRev) {
    if (!loadDocFile) return;
    try {
      const file = await loadDocFile(doc.doc_id, revNum);
      if (!file?.base64) return;
      const url = base64ToBlobUrl(file.base64, file.contentType || doc.mime_type);
      const a = el('a', { href: url, download: file.filename || doc.orig_filename || `${doc.title}` });
      document.body.append(a);
      a.click();
      a.remove();
    } catch (err) {
      readerNotice = { tone: 'err', text: `下载失败：${err?.message || err}` };
      draw();
    }
  }

  async function handleToggleAiAccess() {
    if (busy || isReadOnly || !onUpdateDoc) return;
    busy = true;
    readerNotice = null;
    draw();
    try {
      const next = doc.ai_access === 'allow' ? 'deny' : 'allow';
      await onUpdateDoc(doc.doc_id, { ai_access: next });
    } catch (err) {
      readerNotice = { tone: 'err', text: `切换 AI 访问权限失败：${err?.message || err}` };
      busy = false;
      draw();
    }
  }

  function startEditContent() {
    editMode = 'content';
    editForm = {
      title: doc.title || '',
      category: doc.category || 'other',
      tags: Array.isArray(doc.tags) ? doc.tags.join(', ') : '',
      content: doc.text_content || '',
      note: '',
    };
    readerNotice = null;
    draw();
  }

  function startEditMeta() {
    editMode = 'meta';
    editForm = {
      title: doc.title || '',
      category: doc.category || 'other',
      tags: Array.isArray(doc.tags) ? doc.tags.join(', ') : '',
      ai_access: doc.ai_access || 'allow',
    };
    readerNotice = null;
    draw();
  }

  async function submitEdit() {
    if (!editForm || busy || !onUpdateDoc) return;
    busy = true;
    readerNotice = null;
    draw();
    try {
      const payload =
        editMode === 'content'
          ? {
              title: editForm.title.trim(),
              category: editForm.category,
              tags: editForm.tags,
              content: editForm.content,
              note: editForm.note.trim(),
            }
          : {
              title: editForm.title.trim(),
              category: editForm.category,
              tags: editForm.tags,
              ai_access: editForm.ai_access,
            };
      await onUpdateDoc(doc.doc_id, payload);
      editMode = null;
      editForm = null;
    } catch (err) {
      readerNotice = { tone: 'err', text: `保存失败：${err?.message || err}` };
      busy = false;
      draw();
    }
  }

  async function handleInspectRev(revNum) {
    if (!loadDocText) return;
    busy = true;
    readerNotice = null;
    draw();
    try {
      const res = await loadDocText(doc.doc_id, revNum);
      viewingRev = Number(res?.rev || revNum);
      viewingRevText = String(res?.text || '');
      viewingRevChunks = Array.isArray(res?.chunks) ? res.chunks : [];
      previewFileUrl = '';
      activeTab = 'content';
      readerNotice = { tone: 'ok', text: `当前正在预览历史修订 r${viewingRev}` };
    } catch (err) {
      readerNotice = { tone: 'err', text: `加载修订 r${revNum} 失败：${err?.message || err}` };
    } finally {
      busy = false;
      draw();
    }
  }

  async function handleRollback(revNum) {
    if (busy || isReadOnly || !onRollbackRevision) return;
    busy = true;
    readerNotice = null;
    draw();
    try {
      await onRollbackRevision(doc.doc_id, revNum);
    } catch (err) {
      readerNotice = { tone: 'err', text: `回滚失败：${err?.message || err}` };
      busy = false;
      draw();
    }
  }

  async function handleMove() {
    if (busy || actionBusy || !onMoveDoc || moveTargetPartitionId === doc.partition_id) return;
    busy = true;
    readerNotice = null;
    draw();
    try {
      await onMoveDoc(doc.doc_id, moveTargetPartitionId);
      editMode = null;
    } catch (err) {
      readerNotice = { tone: 'err', text: `移动分区失败：${err?.message || err}` };
      busy = false;
      draw();
    }
  }

  async function handleRestoreDoc() {
    if (busy || actionBusy || !onRestoreDoc) return;
    actionBusy = 'restore';
    confirmPurge = false;
    readerNotice = null;
    draw();
    try {
      await onRestoreDoc(doc.doc_id);
    } catch (err) {
      readerNotice = { tone: 'err', text: `恢复文档失败：${err?.message || err}` };
    } finally {
      actionBusy = '';
      draw();
    }
  }

  async function handlePurgeDoc() {
    if (busy || actionBusy || !onPurgeDoc) return;
    actionBusy = 'purge';
    confirmPurge = false;
    readerNotice = null;
    draw();
    try {
      await onPurgeDoc(doc.doc_id);
    } catch (err) {
      readerNotice = { tone: 'err', text: `彻底删除失败：${err?.message || err}` };
    } finally {
      actionBusy = '';
      draw();
    }
  }

  async function handleTrashDoc() {
    if (busy || actionBusy || !onTrashDoc) return;
    actionBusy = 'trash';
    readerNotice = null;
    draw();
    try {
      await onTrashDoc(doc.doc_id);
    } catch (err) {
      readerNotice = { tone: 'err', text: `移入回收站失败：${err?.message || err}` };
    } finally {
      actionBusy = '';
      draw();
    }
  }

  function renderContentView() {
    const textBody = viewingRevText !== null ? viewingRevText : String(doc.text_content || '');

    if (docType === 'image') {
      if (previewFileLoading) return el('div', { className: 'dash-empty' }, '正在加载图片原件...');
      if (previewFileError) return el('div', { className: 'dash-notice err' }, previewFileError);
      if (!previewFileUrl) {
        return el(
          'div',
          { className: 'dash-empty' },
          el(
            'button',
            { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => void ensureBinaryPreview() },
            '加载图片预览',
          ),
        );
      }
      return el(
        'div',
        { className: 'kb-image-stage' },
        el('img', {
          src: previewFileUrl,
          alt: doc.title,
          className: 'kb-image-preview',
          role: 'button',
          tabindex: '0',
          'aria-label': `放大查看 ${doc.title}`,
          onClick: () => openMediaLightbox({ src: previewFileUrl, title: doc.title }),
          onKeydown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault?.();
              openMediaLightbox({ src: previewFileUrl, title: doc.title });
            }
          },
        }),
        el('div', { className: 'dash-muted', style: { fontSize: '12px', marginTop: '8px' } }, '点击图片可全屏放大查看'),
      );
    }

    if (docType === 'pdf') {
      return el(
        'div',
        { className: 'kb-pdf-wrap' },
        previewFileUrl
          ? el('iframe', {
              src: previewFileUrl,
              title: doc.title,
              className: 'kb-pdf-frame',
            })
          : previewFileLoading
            ? el('div', { className: 'dash-empty' }, '正在加载 PDF 原文...')
            : el(
                'div',
                { className: 'kb-pdf-fallback' },
                previewFileError ? el('div', { className: 'dash-notice err' }, previewFileError) : null,
                el(
                  'button',
                  { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => void ensureBinaryPreview() },
                  '加载 PDF 原文预览',
                ),
              ),
        textBody
          ? el(
              'details',
              { className: 'kb-extracted-details', open: !previewFileUrl },
              el('summary', null, '已抽取文本内容（用于全文检索与 AI 问答）'),
              renderSafeMarkdown(textBody),
            )
          : null,
      );
    }

    if (docType === 'markdown' || docType === 'docx' || docType === 'xlsx') {
      return el(
        'div',
        { className: 'kb-doc-surface' },
        doc.extract_error ? el('div', { className: 'dash-notice warn' }, doc.extract_error) : null,
        docType === 'docx' || docType === 'xlsx'
          ? el(
              'div',
              { className: 'kb-extract-banner' },
              `${typeMeta.icon} 以下为自动抽取的 ${typeMeta.label} 结构化预览，可点击上方「下载原件」获取原始文件。`,
            )
          : null,
        renderSafeMarkdown(textBody),
      );
    }

    // text / csv
    if (String(doc.orig_filename || '').toLowerCase().endsWith('.csv')) {
      return el('div', { className: 'kb-doc-surface' }, renderSafeMarkdown(textBody));
    }
    return el('pre', { className: 'kb-plain-text' }, textBody || '（空文本）');
  }

  function renderChunksView() {
    const chunks = viewingRevChunks !== null ? viewingRevChunks : (Array.isArray(doc.chunks) ? doc.chunks : []);
    if (chunks.length === 0) {
      return el(
        'div',
        { className: 'dash-empty' },
        doc.extract_error || '当前文档无检索文本分段（例如图片或空白文档）。',
      );
    }
    return el(
      'div',
      { className: 'kb-chunks-list' },
      ...chunks.map((ch) => {
        const isHit = Boolean(highlightChunkId && ch.chunk_id === highlightChunkId);
        return el(
          'div',
          {
            className: `kb-chunk-card ${isHit ? 'is-highlighted' : ''}`,
            dataset: { chunkId: ch.chunk_id },
          },
          el(
            'div',
            { className: 'kb-chunk-head' },
            el('span', { className: 'dash-tag dash-mono' }, `#${ch.ordinal}`),
            ch.heading_path
              ? el('span', { className: 'kb-chunk-heading' }, ch.heading_path)
              : el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '正文段落'),
            isHit ? el('span', { className: 'kb-hit-badge' }, '检索命中') : null,
          ),
          el(
            'div',
            { className: 'kb-chunk-body' },
            isHit && highlightTerms.length > 0
              ? renderHighlightedText(ch.content, highlightTerms)
              : ch.content,
          ),
        );
      }),
    );
  }

  function renderRevisionsView() {
    const revs = Array.isArray(doc.revisions) ? doc.revisions : [];
    return el(
      'div',
      { className: 'kb-revisions-list' },
      el(
        'div',
        { className: 'dash-muted', style: { fontSize: '12px', marginBottom: '8px' } },
        '原件只增不改：每次编辑正文、上传新文件或回滚都会创建新的不可变修订版本。',
      ),
      ...revs.map((r) => {
        const isCurrent = Number(r.rev) === Number(doc.current_rev);
        return el(
          'div',
          { className: `kb-rev-row ${isCurrent ? 'is-current' : ''}` },
          el(
            'div',
            { className: 'kb-rev-info' },
            el(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
              el('span', { className: 'dash-tag dash-mono' }, `r${r.rev}`),
              isCurrent ? el('span', { className: 'kb-hit-badge' }, '当前版本') : null,
              el('strong', { style: { fontSize: '13px' } }, r.orig_filename || `${doc.title}`),
              el('span', { className: 'dash-muted dash-mono', style: { fontSize: '12px' } }, formatFileSize(r.size_bytes)),
            ),
            el(
              'div',
              { className: 'dash-muted', style: { fontSize: '12px', marginTop: '3px' } },
              `${r.note || '无备注'} · ${(r.created_at || '').slice(0, 19).replace('T', ' ')} · SHA ${String(r.sha256 || '').slice(0, 10)}`,
            ),
          ),
          el(
            'div',
            { className: 'dash-row-actions' },
            r.has_text && loadDocText
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-sm',
                    disabled: busy,
                    onClick: () => void handleInspectRev(r.rev),
                  },
                  '预览文本',
                )
              : null,
            loadDocFile
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-sm',
                    disabled: busy,
                    onClick: () => void triggerDownload(r.rev),
                  },
                  '下载',
                )
              : null,
            !isCurrent && !isReadOnly && onRollbackRevision
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-sm',
                    disabled: busy,
                    onClick: () => void handleRollback(r.rev),
                  },
                  `回滚到 r${r.rev}`,
                )
              : null,
          ),
        );
      }),
    );
  }

  function draw() {
    const writablePartitions = (Array.isArray(partitions) ? partitions : []).filter((p) => !p.read_only);
    const anyBusy = Boolean(busy || actionBusy);

    replaceChildrenStable(
      wrap,
      el(
        'div',
        { className: 'kb-reader-header' },
        el(
          'div',
          { className: 'kb-reader-title-row' },
          el('span', { className: `kb-type-pill is-${typeMeta.tone || 'txt'}` }, typeMeta.short),
          el('h2', { className: 'kb-reader-title' }, doc.title),
          el('span', { className: 'kb-rev-pill dash-mono' }, `r${doc.current_rev}`),
        ),
        el(
          'div',
          { className: 'kb-reader-meta-row' },
          el('span', { className: 'dash-meta-badge is-shop' }, `分区 ${doc.partition_name || doc.partition_id}`),
          el('span', { className: 'dash-meta-badge' }, doc.category_label || doc.category),
          el(
            'button',
            {
              type: 'button',
              className: `kb-ai-access-btn ${doc.ai_access === 'allow' ? 'is-allow' : 'is-deny'}`,
              disabled: busy || isReadOnly,
              title: '点击切换是否允许 AI 问答与助手访问本篇文档',
              onClick: () => void handleToggleAiAccess(),
            },
            doc.ai_access === 'allow'
              ? [svgIcon('sparkles', { size: 13 }), ' AI 可访问']
              : [svgIcon('lock', { size: 13 }), ' 仅人工阅读（禁止 AI）'],
          ),
          el(
            'span',
            { className: `kb-idx-badge is-${idxMeta.tone}` },
            doc.index_status === 'indexed' ? `已索引 ${doc.chunk_count ?? 0} 段` : idxMeta.label,
          ),
          onOrganizeDify && doc.dify_sync
            ? el(
                'span',
                {
                  className: `dash-tag ${
                    doc.dify_sync.status === 'synced'
                      ? 'tag-ok'
                      : doc.dify_sync.status === 'error'
                        ? 'tag-danger'
                        : doc.dify_sync.status === 'unbound' || doc.dify_sync.status === 'ai_denied'
                          ? 'tag-warn'
                          : 'tag-neutral'
                  }`,
                  title: doc.dify_sync.reason || '',
                },
                doc.dify_sync.label || '同步状态',
              )
            : null,
          ...(Array.isArray(doc.tags) ? doc.tags.map((t) => el('span', { className: 'dash-tag' }, `#${t}`)) : []),
        ),
        doc.status === 'trashed'
          ? el(
              'div',
              { className: 'dash-notice warn kb-trash-banner' },
              el('span', null, '此文档位于回收站中，已从检索与 AI 访问中排除。'),
              el(
                'div',
                { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
                onRestoreDoc
                  ? el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-primary dash-btn-sm',
                        disabled: anyBusy,
                        onClick: () => void handleRestoreDoc(),
                      },
                      actionBusy === 'restore' ? '恢复中...' : '恢复文档',
                    )
                  : null,
                onPurgeDoc
                  ? confirmPurge
                    ? el(
                        'div',
                        { style: { display: 'inline-flex', gap: '6px', alignItems: 'center' } },
                        el(
                          'button',
                          {
                            type: 'button',
                            className: 'dash-btn dash-btn-danger dash-btn-sm',
                            disabled: anyBusy,
                            onClick: () => void handlePurgeDoc(),
                          },
                          actionBusy === 'purge' ? '删除中...' : '确认彻底删除？',
                        ),
                        el(
                          'button',
                          {
                            type: 'button',
                            className: 'dash-btn dash-btn-sm',
                            disabled: anyBusy,
                            onClick: () => {
                              confirmPurge = false;
                              draw();
                            },
                          },
                          '取消',
                        ),
                      )
                    : el(
                        'button',
                        {
                          type: 'button',
                          className: 'dash-btn dash-btn-danger dash-btn-sm',
                          disabled: anyBusy,
                          onClick: () => {
                            confirmPurge = true;
                            draw();
                          },
                        },
                        actionBusy === 'purge' ? '删除中...' : '彻底删除（清除原件）',
                      )
                  : null,
              ),
            )
          : el(
              'div',
              { className: 'kb-reader-actions' },
              el(
                'div',
                { className: 'dam-role-tabs' },
                el(
                  'button',
                  {
                    type: 'button',
                    className: `dash-pill-btn ${activeTab === 'content' ? 'is-active' : ''}`,
                    onClick: () => {
                      activeTab = 'content';
                      editMode = null;
                      draw();
                    },
                  },
                  docType === 'pdf' ? 'PDF 原文' : '正文阅读',
                ),
                el(
                  'button',
                  {
                    type: 'button',
                    className: `dash-pill-btn ${activeTab === 'chunks' ? 'is-active' : ''}`,
                    onClick: () => {
                      activeTab = 'chunks';
                      editMode = null;
                      draw();
                    },
                  },
                  `索引分段 (${doc.chunk_count ?? (doc.chunks?.length || 0)})`,
                ),
                el(
                  'button',
                  {
                    type: 'button',
                    className: `dash-pill-btn ${activeTab === 'revisions' ? 'is-active' : ''}`,
                    onClick: () => {
                      activeTab = 'revisions';
                      editMode = null;
                      draw();
                    },
                  },
                  `修订历史 (${Array.isArray(doc.revisions) ? doc.revisions.length : 1})`,
                ),
              ),
              el(
                'div',
                { className: 'dash-row-actions' },
                onOrganizeDify && docType !== 'image' && docType !== 'video'
                  ? el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-sm',
                        disabled: busy || doc.ai_access === 'deny',
                        'data-kb-action': 'organize_dify_doc',
                        title:
                          doc.ai_access === 'deny'
                            ? '已设为仅人工阅读（禁止 AI 访问），不可整理上传至 Dify'
                            : '单独整理本篇品牌/通用文档（支持规则分段 + AI 润色对比）并上传至对应 Dify 知识库',
                        onClick: () => onOrganizeDify(doc),
                      },
                      svgIcon('box', { size: 13 }),
                      doc.dify_sync?.status === 'synced' ? ' 重新整理并更新 Dify' : ' 整理并上传 Dify',
                    )
                  : null,
                !isReadOnly && (docType === 'markdown' || docType === 'text') && onUpdateDoc
                  ? el(
                      'button',
                      { type: 'button', className: 'dash-btn dash-btn-sm', disabled: busy, onClick: startEditContent },
                      svgIcon('sliders', { size: 13 }),
                      ' 编辑正文',
                    )
                  : null,
                !isReadOnly && onUpdateDoc
                  ? el(
                      'button',
                      { type: 'button', className: 'dash-btn dash-btn-sm', disabled: busy, onClick: startEditMeta },
                      '编辑标签/分类',
                    )
                  : null,
                !isReadOnly && onOpenUploadRevision
                  ? el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-sm',
                        disabled: busy,
                        onClick: () => onOpenUploadRevision(doc),
                      },
                      svgIcon('send', { size: 13 }),
                      ' 上传新修订',
                    )
                  : null,
                onMoveDoc && writablePartitions.length > 1
                  ? el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-sm',
                        disabled: busy,
                        onClick: () => {
                          editMode = editMode === 'move' ? null : 'move';
                          moveTargetPartitionId = doc.partition_id;
                          draw();
                        },
                      },
                      '移动分区',
                    )
                  : null,
                loadDocFile
                  ? el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-sm',
                        disabled: busy,
                        onClick: () => void triggerDownload(viewingRev),
                      },
                      svgIcon('download', { size: 13 }),
                      ' 下载原件',
                    )
                  : null,
                onTrashDoc
                  ? el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-danger-soft dash-btn-sm',
                        disabled: anyBusy,
                        onClick: () => void handleTrashDoc(),
                      },
                      actionBusy === 'trash' ? '移入中...' : '移入回收站',
                    )
                  : null,
              ),
            ),
      ),
      readerNotice ? el('div', { className: `dash-notice ${readerNotice.tone}` }, readerNotice.text) : null,
      editMode === 'move'
        ? el(
            'div',
            { className: 'brand-inline-editor' },
            el('div', { style: { fontWeight: '600', marginBottom: '8px' } }, '移动文档到其他知识分区'),
            el(
              'div',
              { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
              el(
                'select',
                {
                  className: 'dash-select',
                  'aria-label': '选择目标知识分区',
                  onChange: (e) => {
                    moveTargetPartitionId = e.target.value;
                  },
                },
                ...writablePartitions.map((p) =>
                  el(
                    'option',
                    { value: p.partition_id, selected: p.partition_id === moveTargetPartitionId },
                    `${p.kind === 'global' ? '通用 · ' : '品牌 · '}${p.name}`,
                  ),
                ),
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-primary dash-btn-sm',
                  disabled: busy,
                  onClick: () => void handleMove(),
                },
                '确认移动',
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  onClick: () => {
                    editMode = null;
                    draw();
                  },
                },
                '取消',
              ),
            ),
          )
        : null,
      (editMode === 'content' || editMode === 'meta') && editForm
        ? el(
            'div',
            { className: 'brand-inline-editor' },
            el(
              'div',
              { className: 'dash-form-grid' },
              el(
                'label',
                { className: 'dash-field' },
                el('span', { className: 'dash-field-label' }, '文档标题'),
                el('input', {
                  type: 'text',
                  className: 'dash-input',
                  value: editForm.title,
                  onInput: (e) => {
                    editForm.title = e.target.value;
                  },
                }),
              ),
              el(
                'label',
                { className: 'dash-field' },
                el('span', { className: 'dash-field-label' }, '文档分类'),
                el(
                  'select',
                  {
                    className: 'dash-select',
                    onChange: (e) => {
                      editForm.category = e.target.value;
                    },
                  },
                  ...KB_CATEGORIES.map((c) =>
                    el('option', { value: c.key, selected: editForm.category === c.key }, c.label),
                  ),
                ),
              ),
              el(
                'label',
                { className: 'dash-field dash-field-full' },
                el('span', { className: 'dash-field-label' }, '标签（逗号分隔）'),
                el('input', {
                  type: 'text',
                  className: 'dash-input',
                  placeholder: '例如：参数, 驮包, 防水',
                  value: editForm.tags,
                  onInput: (e) => {
                    editForm.tags = e.target.value;
                  },
                }),
              ),
              editMode === 'content'
                ? el(
                    'label',
                    { className: 'dash-field dash-field-full' },
                    el('span', { className: 'dash-field-label' }, `Markdown 正文（保存后将生成新修订 r${Number(doc.current_rev || 1) + 1}）`),
                    el('textarea', {
                      className: 'dash-input kb-md-textarea',
                      rows: 14,
                      value: editForm.content,
                      onInput: (e) => {
                        editForm.content = e.target.value;
                      },
                    }),
                  )
                : null,
              editMode === 'content'
                ? el(
                    'label',
                    { className: 'dash-field dash-field-full' },
                    el('span', { className: 'dash-field-label' }, '修订说明（选填）'),
                    el('input', {
                      type: 'text',
                      className: 'dash-input',
                      placeholder: '例如：补充 2026 新款尺寸参数',
                      value: editForm.note,
                      onInput: (e) => {
                        editForm.note = e.target.value;
                      },
                    }),
                  )
                : null,
            ),
            el(
              'div',
              { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '10px' } },
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  disabled: busy,
                  onClick: () => {
                    editMode = null;
                    editForm = null;
                    draw();
                  },
                },
                '取消',
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-primary dash-btn-sm',
                  disabled: busy,
                  onClick: () => void submitEdit(),
                },
                busy ? '保存中...' : (editMode === 'content' ? `保存新修订 r${Number(doc.current_rev || 1) + 1}` : '保存元信息'),
              ),
            ),
          )
        : null,
      el(
        'div',
        { className: 'kb-reader-body' },
        activeTab === 'revisions'
          ? renderRevisionsView()
          : activeTab === 'chunks'
            ? renderChunksView()
            : renderContentView(),
      ),
    );
  }

  draw();
  if ((docType === 'pdf' || docType === 'image') && activeTab === 'content') {
    void ensureBinaryPreview();
  }
  return wrap;
}
