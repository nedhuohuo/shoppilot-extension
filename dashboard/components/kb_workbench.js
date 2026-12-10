/**
 * 品牌与通用知识库三栏工作台（零 innerHTML）。
 *
 * 布局：
 * - 左栏：分区树（通用知识库 + 品牌分区 + 回收站切换 + 管理品牌入口）
 * - 中栏：分类筛选 + 全文检索（支持本品牌 + 通用联合搜索）+ 文档列表 / 命中片段卡片 + 新建/上传按钮
 * - 右栏：kb_reader 安全阅读器 / Markdown 编辑 / 修订回滚 / PDF & 图片预览
 */

import { GLOBAL_KB_PARTITION_ID, KB_CATEGORIES } from '../../shared/protocol.js';
import { appendChildren, clearNode, el, isImeComposing, withScrollPreservation } from '../../shared/dom_primitives.js';
import { svgIcon } from '../../shared/icons.js';
import {
  DOC_TYPE_META,
  formatFileSize,
  renderHighlightedText,
  renderKbReader,
} from './kb_reader.js';
import { renderKbQaDrawer } from './kb_qa.js';
import { renderBrandDifyModal } from './brand_dify_modal.js';

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`));
    reader.readAsDataURL(file);
  });
}

export function renderKbWorkbench({
  initialPartitionId = GLOBAL_KB_PARTITION_ID,
  initialDocId = '',
  initialAskOpen = false,
  products = [],
  loadPartitions,
  loadDocuments,
  loadDocumentDetail,
  loadDocFile,
  loadDocText,
  searchKb,
  askKb = null,
  askKbStream = null,
  onCreateMarkdown,
  onUploadFile,
  onUpdateDoc,
  onRollbackRevision,
  onMoveDoc,
  onTrashDoc,
  onRestoreDoc,
  onPurgeDoc,
  onSyncFolder = null,
  onPreviewDifyPartition = null,
  onOrganizeDifyDoc = null,
  onUploadDifyBrands = null,
  onRemoveDifyBrandDoc = null,
  onOpenDifySettings = null,
  standalonePortalUrl = '',
  onOpenBrandManager = null,
  onNavigate = null,
} = {}) {
  const root = el('div', { className: 'dash-main kb-main' });
  const mainSlot = el('div', {
    className: 'kb-main-slot',
    style: { display: 'flex', flexDirection: 'column', flex: '1', minHeight: '0', gap: '14px' },
  });
  const modalSlot = el('div', { className: 'kb-modal-slot' });
  root.append(mainSlot, modalSlot);

  const qaState = {
    turns: [],
    conversationId: '',
    egressAck: undefined,
    selectedCoreId: '',
    draftInput: '',
    errorText: '',
  };

  let partitions = [];
  let totalTrashed = 0;
  let activePartitionId = String(initialPartitionId || GLOBAL_KB_PARTITION_ID);
  let trashMode = false;
  let qaDrawerOpen = Boolean(initialAskOpen);
  let categoryFilter = 'all';
  let searchQuery = '';
  let includeGlobalInSearch = true;

  let documents = [];
  let searchHits = null; // null 表示浏览文档列表；数组表示检索片段结果
  let selectedDocId = String(initialDocId || '');
  let currentDoc = null;
  let highlightChunkId = '';
  let highlightTerms = [];

  let loadingList = false;
  let loadingDoc = false;
  let syncingFolder = false;
  let folderUploading = false;
  let wbNotice = null;
  let createModal = null; // { title, category, tags, ai_access, content, saving, error }
  let uploadModal = null; // { docId, docTitle, file, title, category, tags, ai_access, note, saving, error }
  let difyBrandModalNode = null; // 持久挂载的弹窗 DOM，避免工作台重绘销毁其内部状态/暂存稿
  let difyBrandModalDirty = false;

  function openBrandDifyModal({ mode, partitionId, partitionName, docId = '' }) {
    if (typeof onUploadDifyBrands !== 'function') return;
    difyBrandModalDirty = false;
    difyBrandModalNode = renderBrandDifyModal({
      mode,
      partitionId,
      partitionName,
      docId,
      onPreviewPartition: onPreviewDifyPartition,
      onOrganizeDoc: onOrganizeDifyDoc,
      onUploadBrandDocs: onUploadDifyBrands,
      onRemoveBrandDoc: onRemoveDifyBrandDoc,
      onOpenDifySettings,
      onUploaded: () => {
        difyBrandModalDirty = true;
      },
      onClose: () => {
        const shouldRefresh = difyBrandModalDirty;
        difyBrandModalNode = null;
        difyBrandModalDirty = false;
        drawModals();
        if (shouldRefresh) {
          void refreshPartitionsAndList({ keepDoc: true });
        }
      },
    });
    drawModals();
  }

  function activePartitionMeta() {
    return partitions.find((p) => p.partition_id === activePartitionId) || partitions[0] || null;
  }

  async function refreshPartitionsAndList({ keepDoc = true } = {}) {
    loadingList = true;
    draw();
    try {
      const partRes = await loadPartitions();
      partitions = Array.isArray(partRes?.partitions) ? partRes.partitions : [];
      totalTrashed = Number(partRes?.total_trashed || 0);
      if (!partitions.some((p) => p.partition_id === activePartitionId) && partitions.length > 0) {
        activePartitionId = partitions[0].partition_id;
      }

      if (searchQuery.trim() && !trashMode) {
        const sRes = await searchKb({
          q: searchQuery.trim(),
          partition_id: activePartitionId,
          include_global: includeGlobalInSearch ? '1' : '0',
          category: categoryFilter === 'all' ? '' : categoryFilter,
        });
        searchHits = Array.isArray(sRes?.hits) ? sRes.hits : [];
      } else {
        searchHits = null;
        const docsRes = await loadDocuments({
          partition_id: trashMode ? '' : activePartitionId,
          category: categoryFilter === 'all' ? '' : categoryFilter,
          status: trashMode ? 'trashed' : 'active',
        });
        documents = Array.isArray(docsRes) ? docsRes : [];
      }

      if (keepDoc && selectedDocId) {
        await selectDocument(selectedDocId, { silentNavigate: true });
      } else if (!keepDoc) {
        selectedDocId = '';
        currentDoc = null;
      }
    } catch (err) {
      wbNotice = { tone: 'err', text: `加载知识库失败：${err?.message || err}` };
    } finally {
      loadingList = false;
      draw();
    }
  }

  async function selectDocument(docId, { chunkId = '', terms = [], silentNavigate = false } = {}) {
    const cleanId = String(docId || '').trim();
    if (!cleanId) {
      selectedDocId = '';
      currentDoc = null;
      draw();
      return;
    }
    selectedDocId = cleanId;
    highlightChunkId = chunkId;
    highlightTerms = Array.isArray(terms) ? terms : [];
    loadingDoc = true;
    draw();
    try {
      currentDoc = await loadDocumentDetail(cleanId);
      if (!silentNavigate && onNavigate) {
        onNavigate(currentDoc?.partition_id || activePartitionId, cleanId);
      }
    } catch (err) {
      currentDoc = null;
      wbNotice = { tone: 'err', text: `加载文档详情失败：${err?.message || err}` };
    } finally {
      loadingDoc = false;
      draw();
    }
  }

  function switchPartition(partId) {
    trashMode = false;
    activePartitionId = partId;
    selectedDocId = '';
    currentDoc = null;
    highlightChunkId = '';
    highlightTerms = [];
    onNavigate?.(partId, '');
    void refreshPartitionsAndList({ keepDoc: false });
  }

  function hasUnsavedCreateDraft() {
    return Boolean(
      createModal &&
        (String(createModal.title || '').trim() || String(createModal.content || '').trim()),
    );
  }

  function requestCloseCreateModal() {
    if (!createModal || createModal.saving) return;
    if (hasUnsavedCreateDraft()) {
      const confirmFn =
        typeof window !== 'undefined' && typeof window.confirm === 'function'
          ? window.confirm.bind(window)
          : typeof globalThis !== 'undefined' && typeof globalThis.confirm === 'function'
            ? globalThis.confirm.bind(globalThis)
            : null;
      if (confirmFn && !confirmFn('当前新建 Markdown 弹窗有未保存的标题或正文，确定放弃并关闭吗？')) {
        return;
      }
    }
    createModal = null;
    drawModals();
  }

  function requestCloseUploadModal() {
    if (!uploadModal || uploadModal.saving) return;
    uploadModal = null;
    drawModals();
  }

  let modalEscapeBound = false;
  function handleModalKeydown(e) {
    if (!e || e.key !== 'Escape' || e.__kbModalEscHandled) return;
    if (difyBrandModalNode) return;
    if (uploadModal) {
      e.__kbModalEscHandled = true;
      e.preventDefault?.();
      requestCloseUploadModal();
    } else if (createModal) {
      e.__kbModalEscHandled = true;
      e.preventDefault?.();
      requestCloseCreateModal();
    }
  }

  function syncModalEscapeListener() {
    const needListener = Boolean(createModal || uploadModal);
    if (needListener && !modalEscapeBound) {
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('keydown', handleModalKeydown);
        modalEscapeBound = true;
      }
    } else if (!needListener && modalEscapeBound) {
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('keydown', handleModalKeydown);
        modalEscapeBound = false;
      }
    }
  }

  function drawModals() {
    clearNode(modalSlot);
    appendChildren(modalSlot, ...renderModals());
    syncModalEscapeListener();
  }

  function openCreateModal() {
    createModal = {
      title: '',
      category: activePartitionId === GLOBAL_KB_PARTITION_ID ? 'platform_rules' : 'product_manual',
      tags: '',
      ai_access: 'allow',
      content: '',
      saving: false,
      error: '',
    };
    drawModals();
  }

  function openUploadModal(existingDoc = null) {
    uploadModal = {
      docId: existingDoc?.doc_id || '',
      docTitle: existingDoc?.title || '',
      file: null,
      title: '',
      category: existingDoc?.category || (activePartitionId === GLOBAL_KB_PARTITION_ID ? 'platform_rules' : 'product_manual'),
      tags: '',
      ai_access: existingDoc?.ai_access || 'allow',
      note: '',
      saving: false,
      error: '',
    };
    drawModals();
  }

  async function submitCreateModal() {
    if (!createModal || createModal.saving) return;
    if (!createModal.title.trim()) {
      createModal.error = '请输入文档标题';
      drawModals();
      return;
    }
    createModal.saving = true;
    createModal.error = '';
    drawModals();
    try {
      const created = await onCreateMarkdown({
        partition_id: activePartitionId,
        title: createModal.title.trim(),
        category: createModal.category,
        tags: createModal.tags.trim(),
        ai_access: createModal.ai_access,
        content: createModal.content,
      });
      createModal = null;
      drawModals();
      wbNotice = { tone: 'ok', text: `已新建知识文档「${created?.title || ''}」` };
      selectedDocId = created?.doc_id || '';
      currentDoc = created || null;
      await refreshPartitionsAndList({ keepDoc: true });
    } catch (err) {
      createModal.saving = false;
      createModal.error = err?.message || String(err);
      drawModals();
    }
  }

  async function submitUploadModal() {
    if (!uploadModal || uploadModal.saving) return;
    if (!uploadModal.file) {
      uploadModal.error = '请先选择要上传的文件（支持 MD / TXT / CSV / PDF / DOCX / XLSX / 图片）';
      drawModals();
      return;
    }
    uploadModal.saving = true;
    uploadModal.error = '';
    drawModals();
    try {
      const fileBase64 = await readFileAsBase64(uploadModal.file);
      const uploaded = await onUploadFile({
        partition_id: activePartitionId,
        doc_id: uploadModal.docId || undefined,
        filename: uploadModal.file.name,
        contentType: uploadModal.file.type || 'application/octet-stream',
        fileBase64,
        title: uploadModal.title.trim(),
        category: uploadModal.category,
        tags: uploadModal.tags.trim(),
        ai_access: uploadModal.ai_access,
        note: uploadModal.note.trim(),
      });
      const isRev = Boolean(uploadModal.docId);
      uploadModal = null;
      drawModals();
      wbNotice = {
        tone: 'ok',
        text: isRev
          ? `已上传新修订 r${uploaded?.current_rev || ''}`
          : `已上传并索引「${uploaded?.title || ''}」`,
      };
      selectedDocId = uploaded?.doc_id || '';
      currentDoc = uploaded || null;
      await refreshPartitionsAndList({ keepDoc: true });
    } catch (err) {
      uploadModal.saving = false;
      uploadModal.error = err?.message || String(err);
      drawModals();
    }
  }

  async function handleSyncFolder() {
    if (typeof onSyncFolder !== 'function' || syncingFolder) return;
    syncingFolder = true;
    draw();
    try {
      const res = await onSyncFolder();
      const newBrands = (res?.auto_created_brands || []).map((b) => b.name).join('、');
      wbNotice = {
        tone: 'ok',
        text:
          `文件夹同步完成：新增 ${res?.added ?? 0} · 更新 ${res?.updated ?? 0} · 恢复 ${res?.restored ?? 0} · 移入回收站 ${res?.trashed ?? 0} · 未变更 ${res?.unchanged ?? 0}` +
          (newBrands ? ` · 自动识别新品牌：${newBrands}` : ''),
      };
      await refreshPartitionsAndList({ keepDoc: true });
    } catch (err) {
      wbNotice = { tone: 'err', text: `同步品牌文件夹失败：${err?.message || err}` };
    } finally {
      syncingFolder = false;
      draw();
    }
  }

  async function handleFolderFilesSelected(fileList) {
    const files = Array.from(fileList || []).filter((f) => f && f.size > 0);
    if (!files.length || typeof onUploadFile !== 'function' || folderUploading) return;
    folderUploading = true;
    let okCount = 0;
    const failed = [];
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const relPath = String(file.webkitRelativePath || '');
      wbNotice = { tone: 'info', text: `正在上传文件夹 (${i + 1}/${files.length})：${relPath || file.name}` };
      draw();
      try {
        const fileBase64 = await readFileAsBase64(file);
        await onUploadFile({
          partition_id: activePartitionId,
          filename: file.name,
          contentType: file.type || 'application/octet-stream',
          fileBase64,
          category: categoryFilter === 'all' ? 'other' : categoryFilter,
          relative_path: relPath,
        });
        okCount += 1;
      } catch (err) {
        failed.push(`${file.name} (${err?.message || err})`);
      }
    }
    folderUploading = false;
    wbNotice = {
      tone: failed.length ? 'warn' : 'ok',
      text: `文件夹上传完成：成功 ${okCount} 个${failed.length ? `，跳过/失败 ${failed.length} 个（${failed.slice(0, 3).join('；')}）` : ''}`,
    };
    await refreshPartitionsAndList({ keepDoc: true });
  }

  function renderModals() {
    const nodes = [];
    if (createModal) {
      const cm = createModal;
      const partMeta = activePartitionMeta();
      nodes.push(
        el(
          'div',
          {
            className: 'dash-modal-backdrop',
            onKeydown: handleModalKeydown,
            onClick: (e) => {
              if (e.target === e.currentTarget && !cm.saving) {
                requestCloseCreateModal();
              }
            },
          },
          el(
            'div',
            {
              className: 'dash-modal dash-modal-wide',
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': '新建 Markdown 文档',
              tabindex: '-1',
            },
            el(
              'div',
              { className: 'dash-modal-header' },
              el(
                'div',
                null,
                el('h2', { className: 'dash-modal-heading' }, '新建 Markdown 文档'),
                el('div', { className: 'dash-modal-subtitle' }, `所属分区：${partMeta?.name || ''}`),
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-modal-close-btn',
                  'aria-label': '关闭弹窗',
                  disabled: cm.saving,
                  onClick: () => requestCloseCreateModal(),
                },
                '×',
              ),
            ),
            el(
              'div',
              { className: 'dash-modal-body' },
              cm.error ? el('div', { className: 'dash-notice err' }, cm.error) : null,
              el(
                'div',
                { className: 'dash-form-grid' },
                el(
                  'label',
                  { className: 'dash-field' },
                  el('span', { className: 'dash-field-label' }, '标题 *'),
                  el('input', {
                    type: 'text',
                    className: 'dash-input',
                    placeholder: '例如：示例品牌驮包核心卖点话术',
                    value: cm.title,
                    onInput: (e) => {
                      cm.title = e.target.value;
                    },
                  }),
                ),
                el(
                  'label',
                  { className: 'dash-field' },
                  el('span', { className: 'dash-field-label' }, '分类'),
                  el(
                    'select',
                    {
                      className: 'dash-select',
                      onChange: (e) => {
                        cm.category = e.target.value;
                      },
                    },
                    ...KB_CATEGORIES.map((c) =>
                      el('option', { value: c.key, selected: cm.category === c.key }, c.label),
                    ),
                  ),
                ),
                el(
                  'label',
                  { className: 'dash-field' },
                  el('span', { className: 'dash-field-label' }, '标签（逗号分隔）'),
                  el('input', {
                    type: 'text',
                    className: 'dash-input',
                    placeholder: '例如：防水, 车前包',
                    value: cm.tags,
                    onInput: (e) => {
                      cm.tags = e.target.value;
                    },
                  }),
                ),
                el(
                  'label',
                  { className: 'dash-field' },
                  el('span', { className: 'dash-field-label' }, 'AI 访问权限'),
                  el(
                    'select',
                    {
                      className: 'dash-select',
                      onChange: (e) => {
                        cm.ai_access = e.target.value;
                      },
                    },
                    el('option', { value: 'allow', selected: cm.ai_access === 'allow' }, '允许 AI 问答与助手引用'),
                    el('option', { value: 'deny', selected: cm.ai_access === 'deny' }, '仅人工阅读（禁止发送给 AI）'),
                  ),
                ),
                el(
                  'label',
                  { className: 'dash-field dash-field-full' },
                  el('span', { className: 'dash-field-label' }, '正文（支持 Markdown 标题、列表、表格、代码块）'),
                  el('textarea', {
                    className: 'dash-input kb-md-textarea',
                    rows: 11,
                    placeholder: '# 标题\n\n- 核心卖点 1\n- 核心卖点 2',
                    value: cm.content,
                    onInput: (e) => {
                      cm.content = e.target.value;
                    },
                  }),
                ),
              ),
            ),
            el(
              'div',
              { className: 'dash-modal-footer' },
              el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '保存后自动建立中文全文索引'),
              el(
                'div',
                { style: { display: 'flex', gap: '8px' } },
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn',
                    disabled: cm.saving,
                    onClick: () => requestCloseCreateModal(),
                  },
                  '取消',
                ),
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-primary',
                    disabled: cm.saving,
                    onClick: () => void submitCreateModal(),
                  },
                  cm.saving ? '创建中...' : '创建并索引',
                ),
              ),
            ),
          ),
        ),
      );
    }

    if (uploadModal) {
      const um = uploadModal;
      const isRev = Boolean(um.docId);
      const partMeta = activePartitionMeta();
      nodes.push(
        el(
          'div',
          {
            className: 'dash-modal-backdrop',
            onKeydown: handleModalKeydown,
            onClick: (e) => {
              if (e.target === e.currentTarget && !um.saving) {
                requestCloseUploadModal();
              }
            },
          },
          el(
            'div',
            {
              className: 'dash-modal dash-modal-wide',
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': isRev ? `上传新修订 · ${um.docTitle}` : '上传知识库文档',
              tabindex: '-1',
            },
            el(
              'div',
              { className: 'dash-modal-header' },
              el(
                'div',
                null,
                el('h2', { className: 'dash-modal-heading' }, isRev ? `上传新修订 · ${um.docTitle}` : '上传知识库文档'),
                el(
                  'div',
                  { className: 'dash-modal-subtitle' },
                  isRev
                    ? '原件只增不改，上传后自动生成新修订版本并重建索引。'
                    : `目标分区：${partMeta?.name || ''} · 支持 PDF / DOCX / XLSX / MD / TXT / CSV / 图片（≤50MB）`,
                ),
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-modal-close-btn',
                  'aria-label': '关闭弹窗',
                  disabled: um.saving,
                  onClick: () => requestCloseUploadModal(),
                },
                '×',
              ),
            ),
            el(
              'div',
              { className: 'dash-modal-body' },
              um.error ? el('div', { className: 'dash-notice err' }, um.error) : null,
              el(
                'div',
                { className: 'dash-form-grid' },
                el(
                  'label',
                  { className: 'dash-field dash-field-full kb-upload-dropzone' },
                  el('span', { className: 'dash-field-label' }, '选择本地文件 *'),
                  el('input', {
                    type: 'file',
                    className: 'dash-input',
                    accept: '.md,.markdown,.txt,.csv,.pdf,.docx,.xlsx,.png,.jpg,.jpeg,.webp,.gif',
                    onChange: (e) => {
                      const f = e.target.files?.[0] || null;
                      um.file = f;
                      if (f && !um.title.trim() && !isRev) {
                        um.title = f.name.replace(/\.[^.]+$/, '');
                      }
                      drawModals();
                    },
                  }),
                  um.file
                    ? el(
                        'div',
                        { className: 'brand-stat-pill dash-mono', style: { marginTop: '6px', alignSelf: 'flex-start' } },
                        `已选：${um.file.name} (${formatFileSize(um.file.size)})`,
                      )
                    : null,
                ),
                !isRev
                  ? el(
                      'label',
                      { className: 'dash-field' },
                      el('span', { className: 'dash-field-label' }, '文档标题（留空默认取文件名）'),
                      el('input', {
                        type: 'text',
                        className: 'dash-input',
                        value: um.title,
                        onInput: (e) => {
                          um.title = e.target.value;
                        },
                      }),
                    )
                  : null,
                !isRev
                  ? el(
                      'label',
                      { className: 'dash-field' },
                      el('span', { className: 'dash-field-label' }, '分类'),
                      el(
                        'select',
                        {
                          className: 'dash-select',
                          onChange: (e) => {
                            um.category = e.target.value;
                          },
                        },
                        ...KB_CATEGORIES.map((c) =>
                          el('option', { value: c.key, selected: um.category === c.key }, c.label),
                        ),
                      ),
                    )
                  : null,
                !isRev
                  ? el(
                      'label',
                      { className: 'dash-field' },
                      el('span', { className: 'dash-field-label' }, '标签（逗号分隔）'),
                      el('input', {
                        type: 'text',
                        className: 'dash-input',
                        placeholder: '例如：授权书, 2026',
                        value: um.tags,
                        onInput: (e) => {
                          um.tags = e.target.value;
                        },
                      }),
                    )
                  : null,
                !isRev
                  ? el(
                      'label',
                      { className: 'dash-field' },
                      el('span', { className: 'dash-field-label' }, 'AI 访问权限'),
                      el(
                        'select',
                        {
                          className: 'dash-select',
                          onChange: (e) => {
                            um.ai_access = e.target.value;
                          },
                        },
                        el('option', { value: 'allow', selected: um.ai_access === 'allow' }, '允许 AI 访问'),
                        el('option', { value: 'deny', selected: um.ai_access === 'deny' }, '禁止 AI 访问（适合合同/底价表）'),
                      ),
                    )
                  : null,
                el(
                  'label',
                  { className: 'dash-field dash-field-full' },
                  el('span', { className: 'dash-field-label' }, '修订备注（选填）'),
                  el('input', {
                    type: 'text',
                    className: 'dash-input',
                    placeholder: isRev ? '例如：更新 2026 Q4 参数表' : '例如：品牌方提供原件',
                    value: um.note,
                    onInput: (e) => {
                      um.note = e.target.value;
                    },
                  }),
                ),
              ),
            ),
            el(
              'div',
              { className: 'dash-modal-footer' },
              el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, 'Office 与 PDF 自动抽取正文与表格'),
              el(
                'div',
                { style: { display: 'flex', gap: '8px' } },
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn',
                    disabled: um.saving,
                    onClick: () => requestCloseUploadModal(),
                  },
                  '取消',
                ),
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-primary',
                    disabled: um.saving,
                    onClick: () => void submitUploadModal(),
                  },
                  um.saving ? '上传解析中...' : '确认上传',
                ),
              ),
            ),
          ),
        ),
      );
    }
    if (difyBrandModalNode) {
      nodes.push(difyBrandModalNode);
    }
    return nodes;
  }

  function draw() {
    withScrollPreservation(mainSlot, () => {
      clearNode(mainSlot);
    const curPart = activePartitionMeta();
    const globalPart = partitions.find((p) => p.kind === 'global');
    const brandParts = partitions.filter((p) => p.kind === 'brand');
    const canWriteHere = !trashMode && curPart && !curPart.read_only;

    const searchInputEl = el('input', {
      type: 'search',
      className: 'dash-input kb-search-input',
      'aria-label': '全文检索知识库文档',
      placeholder: '全文检索标题 / 正文 / 表格...',
      value: searchQuery,
      onInput: (e) => {
        searchQuery = e.target.value;
      },
      onKeydown: (e) => {
        if (e.key === 'Enter' && !isImeComposing(e)) {
          void refreshPartitionsAndList({ keepDoc: true });
        }
      },
    });

    const partitionBtn = (p, dotTone) =>
      el(
        'button',
        {
          type: 'button',
          className: `kb-part-item ${!trashMode && activePartitionId === p.partition_id ? 'is-active' : ''} ${p.read_only ? 'is-archived' : ''}`,
          dataset: { partitionId: p.partition_id },
          onClick: () => switchPartition(p.partition_id),
        },
        el(
          'span',
          { className: 'kb-part-name' },
          el('span', { className: `brand-dot ${dotTone}`, 'aria-hidden': 'true' }),
          el('span', { className: 'kb-part-name-text' }, `${p.name}${p.read_only ? ' · 只读' : ''}`),
        ),
        el(
          'span',
          { style: { display: 'flex', alignItems: 'center', gap: '4px' } },
          typeof onUploadDifyBrands === 'function' && p.dify_bound
            ? el('span', { className: 'kb-dify-bound-dot', title: `已绑定知识库 (${p.dify_dataset_id})` }, '已绑定')
            : null,
          el('span', { className: 'kb-part-count dash-mono' }, String(p.doc_count ?? 0)),
        ),
      );

    appendChildren(
      mainSlot,
      el(
        'div',
        { className: 'dash-page-header' },
        el(
          'div',
          null,
          el('h1', { className: 'dash-page-title' }, '品牌与通用知识库'),
          el(
            'div',
            { className: 'dash-muted', style: { fontSize: '12px', marginTop: '2px' } },
            '通用知识库供全部商品参考；每个品牌均拥有独立文档分区、不可变修订历史与全文检索。',
          ),
        ),
        el(
          'div',
          { className: 'dash-row-actions' },
          !trashMode && curPart && typeof onUploadDifyBrands === 'function'
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-primary dash-btn-sm',
                  'data-kb-action': 'open_brand_dify_modal',
                  title: '单独整理当前分区的品牌/通用文档并上传至对应 Dify 知识库（不动单品档案）',
                  onClick: () => {
                    openBrandDifyModal({
                      mode: 'partition',
                      partitionId: curPart.partition_id,
                      partitionName: curPart.name || curPart.partition_id,
                      docId: '',
                    });
                  },
                },
                svgIcon('box', { size: 14 }),
                ' 整理并上传 Dify',
              )
            : null,
          typeof onSyncFolder === 'function'
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  disabled: syncingFolder,
                  onClick: () => void handleSyncFolder(),
                },
                syncingFolder ? '扫描同步中...' : [svgIcon('refresh', { size: 14 }), ' 同步文件夹'],
              )
            : null,
          typeof askKb === 'function'
            ? el(
                'button',
                {
                  type: 'button',
                  className: `dash-btn dash-btn-sm ana-scene-btn${qaDrawerOpen ? ' is-active' : ''}`,
                  'aria-pressed': qaDrawerOpen ? 'true' : 'false',
                  onClick: () => {
                    qaDrawerOpen = !qaDrawerOpen;
                    draw();
                  },
                },
                svgIcon('message', { size: 14 }),
                qaDrawerOpen ? ' 收起 AI 问答' : ' 知识库 AI 问答',
              )
            : null,
          standalonePortalUrl || onOpenBrandManager
            ? el('span', { className: 'profit-toolbar-sep', 'aria-hidden': 'true' })
            : null,
          standalonePortalUrl
            ? el(
                'a',
                {
                  href: standalonePortalUrl,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  className: 'dash-btn dash-btn-sm',
                  style: { textDecoration: 'none' },
                },
                '↗ 独立浏览',
              )
            : null,
          onOpenBrandManager
            ? el(
                'button',
                { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => onOpenBrandManager() },
                '管理品牌',
              )
            : null,
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              onClick: () => void refreshPartitionsAndList({ keepDoc: true }),
            },
            '刷新',
          ),
        ),
      ),
      wbNotice ? el('div', { className: `dash-notice ${wbNotice.tone}` }, wbNotice.text) : null,
      el(
        'div',
        { className: `kb-shell ${qaDrawerOpen && typeof askKb === 'function' ? 'has-qa' : ''}` },
        // ---- 左栏：分区 ----
        el(
          'aside',
          { className: 'kb-part-pane' },
          el('div', { className: 'kb-part-group-title' }, '全局共享'),
          globalPart ? partitionBtn(globalPart, 'is-global') : null,
          brandParts.length > 0 ? el('div', { className: 'kb-part-group-title' }, '品牌知识库') : null,
          ...brandParts.map((p) => partitionBtn(p, 'is-brand')),
          el('div', { className: 'kb-part-spacer' }),
          el('div', { className: 'kb-part-divider' }),
          el(
            'button',
            {
              type: 'button',
              className: `kb-part-item ${trashMode ? 'is-active' : ''}`,
              onClick: () => {
                trashMode = true;
                searchQuery = '';
                searchHits = null;
                selectedDocId = '';
                currentDoc = null;
                void refreshPartitionsAndList({ keepDoc: false });
              },
            },
            el('span', { className: 'kb-part-name' }, '回收站'),
            el('span', { className: 'kb-part-count dash-mono' }, String(totalTrashed)),
          ),
        ),
        // ---- 中栏：文档列表 / 检索结果 ----
        el(
          'section',
          { className: 'kb-list-pane' },
          el(
            'div',
            { className: 'kb-list-head' },
            el(
              'div',
              { className: 'kb-list-head-row' },
              el('h2', { className: 'kb-list-title' }, trashMode ? '回收站' : (curPart?.name || '知识库')),
              canWriteHere
                ? el(
                    'div',
                    { className: 'kb-list-head-actions' },
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-sm',
                        onClick: openCreateModal,
                      },
                      '＋ 新建 MD',
                    ),
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-sm',
                        onClick: () => openUploadModal(null),
                      },
                      svgIcon('send', { size: 13 }),
                      ' 上传',
                    ),
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-sm',
                        disabled: folderUploading,
                        onClick: () => {
                          const picker = el('input', {
                            type: 'file',
                            multiple: true,
                            webkitdirectory: '',
                            directory: '',
                            onChange: (e) => void handleFolderFilesSelected(e.target.files),
                          });
                          picker.click();
                        },
                      },
                      folderUploading ? '上传中...' : [svgIcon('folder', { size: 14 }), ' 传文件夹'],
                    ),
                  )
                : null,
            ),
            curPart?.description && !trashMode
              ? el('div', { className: 'kb-list-desc' }, curPart.description)
              : null,
          ),
          !trashMode
            ? el(
                'div',
                { className: 'kb-list-filters' },
                el(
                  'div',
                  { style: { display: 'flex', gap: '6px' } },
                  searchInputEl,
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'dash-btn dash-btn-sm',
                      onClick: () => void refreshPartitionsAndList({ keepDoc: true }),
                    },
                    '搜索',
                  ),
                  searchQuery.trim()
                    ? el(
                        'button',
                        {
                          type: 'button',
                          className: 'dash-btn dash-btn-sm',
                          onClick: () => {
                            searchQuery = '';
                            searchHits = null;
                            highlightChunkId = '';
                            highlightTerms = [];
                            void refreshPartitionsAndList({ keepDoc: true });
                          },
                        },
                        '清空',
                      )
                    : null,
                ),
                el(
                  'div',
                  { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
                  el(
                    'select',
                    {
                      className: 'dash-select',
                      style: { flex: '1', minWidth: '120px' },
                      'aria-label': '按文档分类筛选',
                      onChange: (e) => {
                        categoryFilter = e.target.value || 'all';
                        void refreshPartitionsAndList({ keepDoc: true });
                      },
                    },
                    el('option', { value: 'all', selected: categoryFilter === 'all' }, '全部分类'),
                    ...KB_CATEGORIES.map((c) =>
                      el('option', { value: c.key, selected: categoryFilter === c.key }, c.label),
                    ),
                  ),
                  activePartitionId !== GLOBAL_KB_PARTITION_ID
                    ? el(
                        'label',
                        { className: 'dash-checkbox-row', style: { margin: '0', fontSize: '12px' } },
                        el('input', {
                          type: 'checkbox',
                          checked: includeGlobalInSearch,
                          onChange: (e) => {
                            includeGlobalInSearch = Boolean(e.target.checked);
                            if (searchQuery.trim()) {
                              void refreshPartitionsAndList({ keepDoc: true });
                            }
                          },
                        }),
                        el('span', null, '检索含通用库'),
                      )
                    : null,
                ),
              )
            : null,
          loadingList
            ? el('div', { className: 'dash-empty' }, '正在加载...')
            : searchHits !== null
              ? el(
                  'div',
                  { className: 'kb-doc-items' },
                  el(
                    'div',
                    { className: 'dash-muted', style: { fontSize: '12px', padding: '0 2px 6px' } },
                    `关键词「${searchQuery.trim()}」命中 ${searchHits.length} 个片段`,
                  ),
                  searchHits.length === 0
                    ? el('div', { className: 'dash-empty' }, '未检索到匹配片段。')
                    : searchHits.map((hit) =>
                        el(
                          'button',
                          {
                            type: 'button',
                            className: `kb-doc-card ${selectedDocId === hit.doc_id && highlightChunkId === hit.chunk_id ? 'is-active' : ''}`,
                            onClick: () =>
                              void selectDocument(hit.doc_id, {
                                chunkId: hit.chunk_id,
                                terms: hit.matched_terms || [searchQuery.trim()],
                              }),
                          },
                          el(
                            'div',
                            { className: 'kb-doc-card-head' },
                            el('strong', { className: 'kb-doc-card-title' }, hit.title),
                            hit.ai_access === 'deny' ? el('span', { title: '禁止 AI 访问' }, svgIcon('lock', { size: 13 })) : null,
                          ),
                          el(
                            'div',
                            { className: 'kb-doc-card-meta' },
                            el(
                              'span',
                              { className: `dash-meta-badge ${hit.is_global ? 'is-shop' : ''}` },
                              hit.is_global ? [svgIcon('book', { size: 12 }), ' 通用'] : hit.partition_name,
                            ),
                            hit.heading_path
                              ? el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, hit.heading_path)
                              : null,
                          ),
                          el(
                            'div',
                            { className: 'kb-search-snippet' },
                            renderHighlightedText(hit.snippet, hit.matched_terms || [searchQuery.trim()]),
                          ),
                        ),
                      ),
                )
              : documents.length === 0
                ? el(
                    'div',
                    { className: 'dash-empty' },
                    trashMode ? '回收站为空。' : '当前分区暂无知识文档，点击上方「＋ 新建 MD」或「上传」开始沉淀。',
                  )
                : el(
                    'div',
                    { className: 'kb-doc-items' },
                    ...documents.map((doc) => {
                      const tm = DOC_TYPE_META[doc.doc_type] || DOC_TYPE_META.text;
                      return el(
                        'button',
                        {
                          type: 'button',
                          className: `kb-doc-card ${selectedDocId === doc.doc_id ? 'is-active' : ''}`,
                          dataset: { docId: doc.doc_id },
                          onClick: () => void selectDocument(doc.doc_id),
                        },
                        el(
                          'div',
                          { className: 'kb-doc-card-head' },
                          el('span', { className: `kb-type-pill is-sm is-${tm.tone || 'txt'}` }, tm.short),
                          el('strong', { className: 'kb-doc-card-title' }, doc.title),
                          doc.ai_access === 'deny' ? el('span', { className: 'kb-lock-tag', title: '禁止 AI 访问' }, svgIcon('lock', { size: 13 })) : null,
                        ),
                        el(
                          'div',
                          { className: 'kb-doc-card-meta' },
                          el('span', { className: 'dash-meta-badge' }, doc.category_label || doc.category),
                          el('span', { className: 'dash-muted dash-mono', style: { fontSize: '12px' } }, `r${doc.current_rev}`),
                          typeof onUploadDifyBrands === 'function' && doc.dify_sync?.status === 'synced'
                            ? el('span', { className: 'kb-idx-badge is-ok', title: doc.dify_sync.reason || '' }, '已同步')
                            : typeof onUploadDifyBrands === 'function' && doc.dify_sync?.status === 'error'
                              ? el('span', { className: 'kb-idx-badge is-err', title: doc.dify_sync.reason || '' }, '同步失败')
                              : null,
                          doc.index_status === 'failed'
                            ? el('span', { className: 'kb-idx-badge is-err' }, '解析失败')
                            : null,
                        ),
                      );
                    }),
                  ),
        ),
        // ---- 右栏：阅读器 ----
        el(
          'section',
          { className: 'kb-reader-pane' },
          loadingDoc
            ? el('div', { className: 'dash-empty' }, '正在加载文档内容...')
            : renderKbReader({
                doc: currentDoc,
                partitions,
                highlightChunkId,
                highlightTerms,
                loadDocFile,
                loadDocText,
                onQuickCreateMd: canWriteHere ? openCreateModal : null,
                onQuickUploadFile: canWriteHere ? () => openUploadModal(null) : null,
                onOrganizeDify:
                  typeof onOrganizeDifyDoc === 'function' && typeof onUploadDifyBrands === 'function'
                    ? (targetDoc) => {
                        openBrandDifyModal({
                          mode: 'doc',
                          partitionId: targetDoc.partition_id || activePartitionId,
                          partitionName: targetDoc.partition_name || curPart?.name || '',
                          docId: targetDoc.doc_id,
                        });
                      }
                    : null,
                onUpdateDoc: async (docId, patch) => {
                  const updated = await onUpdateDoc(docId, patch);
                  currentDoc = updated;
                  wbNotice = { tone: 'ok', text: '文档已更新' };
                  await refreshPartitionsAndList({ keepDoc: true });
                },
                onOpenUploadRevision: (doc) => openUploadModal(doc),
                onRollbackRevision: async (docId, rev) => {
                  const rolled = await onRollbackRevision(docId, rev);
                  currentDoc = rolled;
                  wbNotice = { tone: 'ok', text: `已回滚自 r${rev} 并生成新修订 r${rolled?.current_rev || ''}` };
                  await refreshPartitionsAndList({ keepDoc: true });
                },
                onMoveDoc: async (docId, targetPart) => {
                  const moved = await onMoveDoc(docId, targetPart);
                  currentDoc = moved;
                  activePartitionId = targetPart;
                  wbNotice = { tone: 'ok', text: `已移动文档至「${moved?.partition_name || targetPart}」` };
                  await refreshPartitionsAndList({ keepDoc: true });
                },
                onTrashDoc: async (docId) => {
                  await onTrashDoc(docId);
                  wbNotice = { tone: 'ok', text: '已移入回收站（可随时恢复）' };
                  selectedDocId = '';
                  currentDoc = null;
                  await refreshPartitionsAndList({ keepDoc: false });
                },
                onRestoreDoc: async (docId) => {
                  const restored = await onRestoreDoc(docId);
                  wbNotice = { tone: 'ok', text: `已恢复文档「${restored?.title || ''}」` };
                  trashMode = false;
                  activePartitionId = restored?.partition_id || activePartitionId;
                  selectedDocId = docId;
                  await refreshPartitionsAndList({ keepDoc: true });
                },
                onPurgeDoc: async (docId) => {
                  await onPurgeDoc(docId);
                  wbNotice = { tone: 'ok', text: '已彻底删除文档与磁盘原件' };
                  selectedDocId = '';
                  currentDoc = null;
                  await refreshPartitionsAndList({ keepDoc: false });
                },
              }),
        ),
        qaDrawerOpen && typeof askKb === 'function'
          ? renderKbQaDrawer({
              partition: curPart,
              products,
              qaState,
              onAsk: askKb,
              onAskStream: askKbStream,
              onJumpCitation: (cite) => {
                if (!cite?.doc_id) return;
                if (cite.partition_id && cite.partition_id !== activePartitionId) {
                  activePartitionId = cite.partition_id;
                  trashMode = false;
                }
                void selectDocument(cite.doc_id, {
                  chunkId: cite.chunk_id || '',
                  terms: [],
                });
              },
              onClose: () => {
                qaDrawerOpen = false;
                draw();
              },
            })
          : null,
      ),
    );
    });
  }

  void refreshPartitionsAndList({ keepDoc: Boolean(initialDocId) });
  return root;
}
