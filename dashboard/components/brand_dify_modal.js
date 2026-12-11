/**
 * 品牌与通用知识库文档「单独整理（规范整理 + 可选 AI 润色对比）并上传 Dify 对应知识库」弹窗组件（零 innerHTML）。
 *
 * 定位边界：
 * - 仅针对品牌通用知识库文档（brand_doc / brand_media），绝不触碰单品资源文档；
 * - 默认即时呈现确定性规范整理稿（符合 Dify `\n---\n` 分段规则）；
 * - 可选触发 AI 润色整理，以左右显著对比展示「规范整理稿 vs AI 润色稿」并附校验结果，必须由用户人工确认后才上传 Dify；
 * - 严禁自动修改本地知识库原件。
 */

import { appendChildren, clearNode, el } from '../../shared/dom_primitives.js';
import { svgIcon } from '../../shared/icons.js';
import { renderSafeMarkdown } from './kb_reader.js';

function statusTagMeta(syncObj) {
  const st = syncObj?.status || 'pending';
  if (st === 'synced') return { cls: 'tag-ok', label: syncObj?.label || '已同步 Dify' };
  if (st === 'error') return { cls: 'tag-danger', label: 'Dify 同步失败' };
  if (st === 'ai_denied') return { cls: 'tag-warn', label: '禁止 AI / 不传' };
  if (st === 'unbound') return { cls: 'tag-warn', label: '未绑定 Dify 库' };
  return { cls: 'tag-neutral', label: '待上传 Dify' };
}

export function renderBrandDifyModal({
  mode = 'partition', // 'partition' | 'doc'
  partitionId = '__global__',
  partitionName = '',
  docId = '',
  onPreviewPartition,
  onOrganizeDoc,
  onUploadBrandDocs,
  onRemoveBrandDoc,
  onOpenDifySettings = null,
  onUploaded = null,
  onClose = null,
} = {}) {
  const backdrop = el('div', {
    className: 'dash-modal-backdrop',
    'data-brand-dify-modal': '1',
    onKeydown: (e) => handleEscapeKeydown(e),
    onClick: (e) => {
      if (e.target === e.currentTarget && !busy) {
        requestClose();
      }
    },
  });

  let curMode = mode === 'doc' && docId ? 'doc' : 'partition';
  let curDocId = String(docId || '');
  let cameFromPartition = curMode === 'partition';

  let busy = false;
  let busyLabel = '';
  let notice = null;
  let confirmRemove = false;

  // Partition mode state
  let partitionData = null;
  let selectedDocIds = new Set();
  let includeMediaIndex = true;
  // docId -> { doc_name, markdown, usedAi }（在批量弹窗中对单篇进行过 AI 润色/手工编辑后的暂存稿）
  const stagedOverrides = new Map();

  // Single-doc mode state
  let docData = null;
  let docNameDraft = '';
  let markdownDraft = '';
  let cleanDocName = '';
  let cleanMarkdown = '';
  let aiInstruction = '';
  let showCompare = false;
  let editorTab = 'edit'; // 'edit' | 'preview'

  function hasUnsavedSingleDocEdits() {
    if (curMode !== 'doc' || !docData) return false;
    return docNameDraft !== cleanDocName || markdownDraft !== cleanMarkdown;
  }

  let escapeBound = false;
  function handleEscapeKeydown(e) {
    if (!e || e.key !== 'Escape' || e.__brandDifyEscHandled) return;
    e.__brandDifyEscHandled = true;
    e.preventDefault?.();
    requestClose();
  }
  function cleanupEscapeListener() {
    if (escapeBound && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('keydown', handleEscapeKeydown);
      escapeBound = false;
    }
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', handleEscapeKeydown);
    escapeBound = true;
  }

  function requestClose() {
    if (busy) return;
    if (hasUnsavedSingleDocEdits()) {
      const confirmFn =
        typeof window !== 'undefined' && typeof window.confirm === 'function'
          ? window.confirm.bind(window)
          : typeof globalThis !== 'undefined' && typeof globalThis.confirm === 'function'
            ? globalThis.confirm.bind(globalThis)
            : null;
      if (confirmFn && !confirmFn('当前单篇文档整理稿存在未保存或未上传的改动，确定放弃并关闭吗？')) {
        return;
      }
    }
    cleanupEscapeListener();
    onClose?.();
  }

  async function loadPartition() {
    if (typeof onPreviewPartition !== 'function') return;
    busy = true;
    busyLabel = '正在整理分区文档预览...';
    notice = null;
    draw();
    try {
      const res = await onPreviewPartition({ partition_id: partitionId });
      partitionData = res || null;
      const docs = Array.isArray(res?.documents) ? res.documents : [];
      selectedDocIds = new Set(docs.map((d) => d.doc_id));
      includeMediaIndex = Boolean(res?.media_index?.enabled && !res?.media_index?.requires_public_base_url);
    } catch (err) {
      notice = { tone: 'err', text: `加载分区整理预览失败：${err?.message || err}` };
    } finally {
      busy = false;
      busyLabel = '';
      draw();
    }
  }

  async function loadSingleDoc(targetDocId, { useAi = false } = {}) {
    if (typeof onOrganizeDoc !== 'function') return;
    curDocId = targetDocId;
    confirmRemove = false;
    busy = true;
    busyLabel = useAi ? '正在调用 AI 润色整理品牌文档（不改原件）...' : '正在按 Dify 规范整理文档...';
    notice = null;
    draw();
    try {
      const res = await onOrganizeDoc({
        doc_id: targetDocId,
        use_ai: useAi,
        instruction: useAi ? aiInstruction.trim() : '',
      });
      docData = res || null;
      const staged = !useAi ? stagedOverrides.get(targetDocId) : null;
      docNameDraft = staged?.doc_name || res?.doc_name || '';
      markdownDraft = staged?.markdown || res?.organized_markdown || res?.deterministic_markdown || '';
      if (!useAi) {
        cleanDocName = docNameDraft;
        cleanMarkdown = markdownDraft;
      }
      showCompare = Boolean(useAi && res?.ai?.used_ai);
      if (useAi && res?.ai?.used_ai) {
        notice = {
          tone: res?.validation?.ok ? 'ok' : 'warn',
          text: `AI 润色整理完成（模型 ${res.ai.model_used || '已配置模型'}，耗时 ${res.ai.latency_ms ?? 0}ms）。请核对下方对比视图与最终文稿，确认无误后再上传 Dify。`,
        };
      }
    } catch (err) {
      notice = { tone: 'err', text: `${useAi ? 'AI 润色整理' : '加载整理稿'}失败：${err?.message || err}` };
    } finally {
      busy = false;
      busyLabel = '';
      draw();
    }
  }

  async function handleUploadSingleDoc() {
    if (!docData || typeof onUploadBrandDocs !== 'function' || busy) return;
    if (!docData.binding?.can_upload) {
      notice = { tone: 'warn', text: docData.binding?.reason || '请先完成 Dify 知识库映射与 API Key 配置。' };
      draw();
      return;
    }
    busy = true;
    busyLabel = '正在上传整理稿至对应 Dify 知识库...';
    notice = null;
    draw();
    try {
      const res = await onUploadBrandDocs({
        doc_id: docData.doc_id,
        doc_name: docNameDraft.trim() || docData.doc_name,
        markdown: markdownDraft,
        force: true,
      });
      stagedOverrides.delete(docData.doc_id);
      const uploadedNotice = {
        tone: 'ok',
        text:
          res?.status === 'unchanged'
            ? `内容与 Dify 中现有文档一致，无需重复写入（${res?.doc_name || docNameDraft}）。`
            : `已成功上传至对应 Dify 知识库：${res?.doc_name || docNameDraft}${res?.dify_document_id ? `（ID ${res.dify_document_id}）` : ''}`,
      };
      onUploaded?.(res);
      await loadSingleDoc(docData.doc_id, { useAi: false });
      if (!notice || notice.tone !== 'err') {
        notice = uploadedNotice;
      }
    } catch (err) {
      notice = { tone: 'err', text: `上传至 Dify 失败：${err?.message || err}` };
    } finally {
      busy = false;
      busyLabel = '';
      draw();
    }
  }

  async function handleRemoveSingleDoc() {
    if (!docData || typeof onRemoveBrandDoc !== 'function' || busy) return;
    busy = true;
    busyLabel = '正在从 Dify 移出文档...';
    notice = null;
    draw();
    try {
      await onRemoveBrandDoc({ doc_id: docData.doc_id });
      onUploaded?.({ removed: true, doc_id: docData.doc_id });
      await loadSingleDoc(docData.doc_id, { useAi: false });
      notice = { tone: 'ok', text: '已从对应 Dify 知识库移出该品牌文档（本地知识库原件完整保留）。' };
    } catch (err) {
      notice = { tone: 'err', text: `移出 Dify 文档失败：${err?.message || err}` };
    } finally {
      busy = false;
      busyLabel = '';
      draw();
    }
  }

  async function handleUploadPartitionBatch() {
    if (!partitionData || typeof onUploadBrandDocs !== 'function' || busy) return;
    if (!partitionData.binding?.can_upload) {
      notice = { tone: 'warn', text: partitionData.binding?.reason || '请先完成 Dify 知识库映射与 API Key 配置。' };
      draw();
      return;
    }
    const ids = [...selectedDocIds];
    const wantMedia = Boolean(includeMediaIndex && partitionData.media_index?.enabled);
    if (ids.length === 0 && !wantMedia) {
      notice = { tone: 'warn', text: '请至少勾选 1 篇品牌文档或媒体资源索引后再上传。' };
      draw();
      return;
    }

    busy = true;
    busyLabel = `正在上传选中文档至「${partitionData.partition_name}」对应 Dify 知识库...`;
    notice = null;
    draw();
    try {
      const overridesObj = {};
      for (const id of ids) {
        const ov = stagedOverrides.get(id);
        if (ov) {
          overridesObj[id] = { doc_name: ov.doc_name, markdown: ov.markdown };
        }
      }
      const res = await onUploadBrandDocs({
        partition_id: partitionData.partition_id,
        doc_ids: ids,
        overrides: overridesObj,
        include_media_index: wantMedia,
        force: false,
      });
      const failedIds = new Set((Array.isArray(res?.errors) ? res.errors : []).map((e) => String(e?.doc_id || '')));
      for (const id of ids) {
        if (!failedIds.has(id)) {
          stagedOverrides.delete(id);
        }
      }
      const parts = [
        `上传/更新 ${res?.synced ?? 0} 篇`,
        `未变更 ${res?.unchanged ?? 0} 篇`,
      ];
      if (res?.media_synced) parts.push(`媒体索引已更新`);
      if (res?.cleaned_stale_docs) parts.push(`清理旧文档 ${res.cleaned_stale_docs} 篇`);
      if (res?.failed) parts.push(`失败 ${res.failed} 项`);
      const errDetail = Array.isArray(res?.errors) && res.errors.length > 0
        ? `（${res.errors.slice(0, 2).map((e) => `${e.title || e.doc_id}: ${e.error}`).join('；')}）`
        : '';
      const batchNotice = {
        tone: res?.failed ? 'warn' : 'ok',
        text: `品牌文档同步完成：${parts.join(' · ')}${errDetail}`,
      };
      onUploaded?.(res);
      await loadPartition();
      if (!notice || notice.tone !== 'err') {
        notice = batchNotice;
      }
    } catch (err) {
      notice = { tone: 'err', text: `批量上传品牌文档失败：${err?.message || err}` };
    } finally {
      busy = false;
      busyLabel = '';
      draw();
    }
  }

  function renderBindingBanner(binding) {
    if (!binding) return null;
    if (binding.can_upload) {
      return el(
        'div',
        { className: 'dash-notice ok brand-dify-binding-bar' },
        el(
          'span',
          null,
          `目标知识库：「${binding.partition_name}」 → Dify Dataset `,
          el('code', { className: 'dash-mono' }, binding.dataset_id),
          binding.has_public_base_url ? ' · 已启用外链域名（自动附原件直链）' : ' · 未配外链域名（纯文本可传，附件下载链暂略）',
        ),
      );
    }
    return el(
      'div',
      { className: 'dash-notice warn brand-dify-binding-bar' },
      el('span', null, binding.reason || '尚未完成 Dify 对应知识库配置'),
      typeof onOpenDifySettings === 'function'
        ? el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              onClick: () => {
                cleanupEscapeListener();
                onClose?.();
                onOpenDifySettings();
              },
            },
            svgIcon('settings', { size: 14 }),
            ' 去配置 Dify 知识库映射',
          )
        : null,
    );
  }

  function renderSingleDocBody() {
    if (!docData) {
      return el('div', { className: 'dash-empty' }, busy ? busyLabel : '正在准备整理稿...');
    }
    const val = docData.validation || {};
    const ai = docData.ai || {};
    const isSynced = docData.dify_sync?.status === 'synced';

    return el(
      'div',
      { className: 'brand-dify-doc-pane' },
      renderBindingBanner(docData.binding),
      el(
        'div',
        { className: 'brand-dify-meta-strip' },
        el('span', { className: 'dash-tag' }, `分块 ${val.chunk_count ?? 0} 段（\\n---\\n）`),
        el('span', { className: 'dash-tag' }, `总计 ${markdownDraft.length} 字`),
        el('span', { className: `dash-tag ${val.ok ? 'tag-ok' : 'tag-danger'}` }, val.ok ? '规范校验通过' : '存在阻塞项'),
        isSynced ? el('span', { className: 'dash-tag tag-ok' }, `Dify 已同步`) : el('span', { className: 'dash-tag tag-neutral' }, '尚未同步 Dify'),
      ),
      Array.isArray(val.errors) && val.errors.length > 0
        ? el('div', { className: 'dash-notice err' }, `校验拦截：${val.errors.join('；')}`)
        : null,
      Array.isArray(val.warnings) && val.warnings.length > 0
        ? el('div', { className: 'dash-notice warn' }, `规范提醒：${val.warnings.join('；')}`)
        : null,
      el(
        'div',
        { className: 'dash-form-grid', style: { marginTop: '8px' } },
        el(
          'label',
          { className: 'dash-field' },
          el('span', { className: 'dash-field-label' }, '上传至 Dify 的文档文件名（与单品资源档案独立命名）'),
          el('input', {
            type: 'text',
            className: 'dash-input dash-mono',
            'data-brand-dify-input': 'doc_name',
            value: docNameDraft,
            onInput: (e) => {
              docNameDraft = e.target.value;
            },
          }),
        ),
        el(
          'label',
          { className: 'dash-field' },
          el('span', { className: 'dash-field-label' }, '可选：AI 润色整理要求（仅生成对比草稿，不改本地原件）'),
          el(
            'div',
            { style: { display: 'flex', gap: '6px' } },
            el('input', {
              type: 'text',
              className: 'dash-input',
              style: { flex: '1' },
              'data-brand-dify-input': 'ai_instruction',
              placeholder: '例如：清理 OCR 断行、补齐客服常见检索词、按问答条理分段',
              value: aiInstruction,
              onInput: (e) => {
                aiInstruction = e.target.value;
              },
            }),
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm',
                disabled: busy,
                'data-brand-dify-action': 'ai_polish',
                onClick: () => void loadSingleDoc(docData.doc_id, { useAi: true }),
              },
              svgIcon('sparkles', { size: 14 }),
              ' AI 润色整理',
            ),
          ),
        ),
      ),
      ai.used_ai
        ? el(
            'div',
            { className: 'brand-dify-ai-banner' },
            el(
              'div',
              { className: 'brand-dify-ai-banner-head' },
              el('strong', null, svgIcon('sparkles', { size: 14 }), ` AI 润色建议摘要（模型：${ai.model_used || '已配置模型'}）`),
              el(
                'div',
                { style: { display: 'flex', gap: '6px' } },
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-sm',
                    onClick: () => {
                      showCompare = !showCompare;
                      draw();
                    },
                  },
                  showCompare ? '收起左右对比' : '展开左右对比',
                ),
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-sm',
                    'data-brand-dify-action': 'reset_deterministic',
                    onClick: () => {
                      markdownDraft = docData.deterministic_markdown || '';
                      showCompare = false;
                      notice = { tone: 'info', text: '已恢复为确定性规范整理稿。' };
                      draw();
                    },
                  },
                  '↩ 恢复规范整理稿',
                ),
              ),
            ),
            el('div', { style: { fontSize: '12.5px', marginTop: '4px' } }, ai.changes_summary || ''),
            Array.isArray(ai.suggested_keywords) && ai.suggested_keywords.length > 0
              ? el(
                  'div',
                  { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '6px' } },
                  ...ai.suggested_keywords.map((kw) => el('span', { className: 'dash-tag' }, kw)),
                )
              : null,
          )
        : null,
      showCompare && ai.used_ai
        ? el(
            'div',
            { className: 'brand-dify-compare-grid', 'data-brand-dify-compare': '1' },
            el(
              'div',
              { className: 'brand-dify-compare-col' },
              el('div', { className: 'brand-dify-compare-title' }, '修改前 · 确定性规范整理稿（基准）'),
              el('pre', { className: 'brand-dify-compare-pre' }, docData.deterministic_markdown || ''),
            ),
            el(
              'div',
              { className: 'brand-dify-compare-col is-after' },
              el('div', { className: 'brand-dify-compare-title' }, '修改后 · AI 润色建议稿（可下方微调后确认上传）'),
              el('pre', { className: 'brand-dify-compare-pre' }, docData.organized_markdown || ''),
            ),
          )
        : null,
      el(
        'div',
        { className: 'brand-dify-editor-bar' },
        el(
          'div',
          { className: 'dam-role-tabs' },
          el(
            'button',
            {
              type: 'button',
              className: `dash-pill-btn ${editorTab === 'edit' ? 'is-active' : ''}`,
              onClick: () => {
                editorTab = 'edit';
                draw();
              },
            },
            svgIcon('sliders', { size: 13 }),
            ' 编辑最终上传稿',
          ),
          el(
            'button',
            {
              type: 'button',
              className: `dash-pill-btn ${editorTab === 'preview' ? 'is-active' : ''}`,
              onClick: () => {
                editorTab = 'preview';
                draw();
              },
            },
            svgIcon('book', { size: 13 }),
            ' 渲染预览',
          ),
        ),
        el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '独占一行的 --- 为 Dify 自动分段边界'),
      ),
      editorTab === 'edit'
        ? el('textarea', {
            className: 'dash-input kb-md-textarea brand-dify-textarea',
            rows: 14,
            'aria-label': '最终上传 Markdown 内容',
            'data-brand-dify-input': 'markdown',
            value: markdownDraft,
            onInput: (e) => {
              markdownDraft = e.target.value;
            },
          })
        : el('div', { className: 'brand-dify-preview-box' }, renderSafeMarkdown(markdownDraft)),
    );
  }

  function renderPartitionBody() {
    if (!partitionData) {
      return el('div', { className: 'dash-empty' }, busy ? busyLabel : '正在读取分区文档...');
    }
    const docs = Array.isArray(partitionData.documents) ? partitionData.documents : [];
    const mediaIdx = partitionData.media_index || {};
    const denied = Array.isArray(partitionData.skipped_denied) ? partitionData.skipped_denied : [];

    return el(
      'div',
      { className: 'brand-dify-partition-pane' },
      renderBindingBanner(partitionData.binding),
      el(
        'div',
        { className: 'brand-dify-batch-toolbar' },
        el(
          'div',
          { style: { fontSize: '12.5px', fontWeight: '600' } },
          `可整理品牌文档（共 ${docs.length} 篇，已选 ${selectedDocIds.size} 篇）`,
        ),
        docs.length > 0
          ? el(
              'div',
              { style: { display: 'flex', gap: '6px' } },
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  onClick: () => {
                    selectedDocIds = new Set(docs.map((d) => d.doc_id));
                    draw();
                  },
                },
                '全选',
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  onClick: () => {
                    selectedDocIds = new Set();
                    draw();
                  },
                },
                '清空选择',
              ),
            )
          : null,
      ),
      docs.length === 0
        ? el('div', { className: 'dash-empty', style: { padding: '20px 12px' } }, '当前分区暂无可上传的文本/PDF/Office 品牌文档。')
        : el(
            'div',
            { className: 'brand-dify-batch-list' },
            ...docs.map((item) => {
              const checked = selectedDocIds.has(item.doc_id);
              const tag = statusTagMeta(item.dify_sync);
              const staged = stagedOverrides.get(item.doc_id);
              return el(
                'div',
                { className: `brand-dify-batch-row ${checked ? 'is-selected' : ''}`, dataset: { docId: item.doc_id } },
                el('input', {
                  type: 'checkbox',
                  checked,
                  'aria-label': `选择文档 ${item.title}`,
                  onChange: (e) => {
                    if (e.target.checked) selectedDocIds.add(item.doc_id);
                    else selectedDocIds.delete(item.doc_id);
                    draw();
                  },
                }),
                el(
                  'div',
                  { className: 'brand-dify-batch-info' },
                  el(
                    'div',
                    { className: 'brand-dify-batch-title' },
                    el('strong', null, item.title),
                    el('span', { className: 'dash-meta-badge' }, item.category_label || item.category),
                    el('span', { className: `dash-tag ${tag.cls}` }, tag.label),
                    item.changed_since_sync ? el('span', { className: 'dash-tag tag-warn' }, '内容已更新') : null,
                    staged
                      ? el(
                          'span',
                          { className: 'dash-tag tag-ok' },
                          staged.usedAi
                            ? [svgIcon('sparkles', { size: 12 }), ' 已 AI 润色待传']
                            : [svgIcon('check', { size: 12 }), ' 已手动微调'],
                        )
                      : null,
                  ),
                  el(
                    'div',
                    { className: 'dash-muted dash-mono', style: { fontSize: '12px', marginTop: '2px' } },
                    `${staged?.doc_name || item.doc_name} · ${item.chunk_count} 段 · ${item.char_count} 字`,
                  ),
                ),
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-sm',
                    disabled: busy,
                    'data-brand-dify-open-doc': item.doc_id,
                    onClick: () => {
                      curMode = 'doc';
                      void loadSingleDoc(item.doc_id, { useAi: false });
                    },
                  },
                  '预览 / AI 润色',
                ),
              );
            }),
          ),
      mediaIdx.enabled
        ? el(
            'div',
            { className: 'brand-dify-media-card' },
            el(
              'label',
              { className: 'dash-checkbox-row', style: { margin: '0' } },
              el('input', {
                type: 'checkbox',
                checked: includeMediaIndex,
                disabled: Boolean(mediaIdx.requires_public_base_url),
                onChange: (e) => {
                  includeMediaIndex = Boolean(e.target.checked);
                  draw();
                },
              }),
              el(
                'span',
                null,
                `同步媒体直链索引：${mediaIdx.doc_name}（收录 ${mediaIdx.media_count} 项图片/视频，${mediaIdx.chunk_count} 段）`,
              ),
            ),
            mediaIdx.requires_public_base_url
              ? el(
                  'div',
                  { className: 'dash-muted', style: { fontSize: '12px', marginTop: '4px', color: 'var(--sp-warn)' } },
                  '需先在「Dify 配置 → 1. 对外媒体直链域名」保存外链域名后方可同步图片/视频直链索引。',
                )
              : null,
          )
        : null,
      denied.length > 0
        ? el(
            'div',
            { className: 'dash-notice info', style: { marginTop: '10px', fontSize: '12px' } },
            svgIcon('lock', { size: 13 }),
            ` 已自动隔离 ${denied.length} 篇「仅人工阅读（禁止 AI 访问）」文档，绝不上传 Dify：${denied.map((d) => d.title).join('、')}`,
          )
        : null,
    );
  }

  function draw() {
    const prevBatchScrollTop = Number(backdrop.querySelector?.('.brand-dify-batch-list')?.scrollTop || 0);
    const prevBodyScrollTop = Number(backdrop.querySelector?.('.dash-modal-body')?.scrollTop || 0);
    clearNode(backdrop);
    const titleText =
      curMode === 'doc'
        ? `单独整理品牌文档 · ${docData?.title || curDocId}`
        : `品牌文档整理并上传 Dify · ${partitionData?.partition_name || partitionName || partitionId}`;
    const subtitleText =
      curMode === 'doc'
        ? '仅整理本篇品牌/通用知识库文档（绝不触碰单品资源档案），支持确定性分段预览、可选 AI 润色对比与人工确认后上传。'
        : '按当前知识库分区单独整理并上传品牌/通用文档至对应 Dify 知识库（与单品资源档案完全独立，互不干扰）。';

    const canUploadSingle = Boolean(docData?.binding?.can_upload && !busy);
    const canUploadBatch = Boolean(partitionData?.binding?.can_upload && !busy);

    appendChildren(
      backdrop,
      el(
        'div',
        {
          className: 'dash-modal dash-modal-xl',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': titleText,
          tabindex: '-1',
        },
        el(
          'div',
          { className: 'dash-modal-header' },
          el(
            'div',
            null,
            el('h3', { className: 'dash-modal-heading' }, titleText),
            el('div', { className: 'dash-modal-subtitle' }, subtitleText),
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-modal-close-btn',
              'aria-label': '关闭弹窗',
              disabled: busy,
              onClick: () => requestClose(),
            },
            '×',
          ),
        ),
        el(
          'div',
          { className: 'dash-modal-body' },
          notice ? el('div', { className: `dash-notice ${notice.tone}`, style: { marginBottom: '10px' } }, notice.text) : null,
          busy ? el('div', { className: 'dash-notice info', style: { marginBottom: '10px' } }, busyLabel || '处理中...') : null,
          curMode === 'doc' ? renderSingleDocBody() : renderPartitionBody(),
        ),
        el(
          'div',
          { className: 'dash-modal-footer' },
          el(
            'div',
            { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
            curMode === 'doc' && cameFromPartition
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-sm',
                    disabled: busy,
                    onClick: () => {
                      if (docData && markdownDraft.trim()) {
                        stagedOverrides.set(docData.doc_id, {
                          doc_name: docNameDraft.trim() || docData.doc_name,
                          markdown: markdownDraft,
                          usedAi: Boolean(docData.ai?.used_ai),
                        });
                      }
                      confirmRemove = false;
                      curMode = 'partition';
                      notice = { tone: 'info', text: '已暂存本篇整理稿到批量上传清单。' };
                      draw();
                    },
                  },
                  '← 暂存并返回分区清单',
                )
              : null,
            curMode === 'doc' && docData?.dify_sync?.status === 'synced' && typeof onRemoveBrandDoc === 'function'
              ? confirmRemove
                ? el(
                    'div',
                    { style: { display: 'inline-flex', gap: '6px', alignItems: 'center' } },
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-danger dash-btn-sm',
                        disabled: busy,
                        'data-brand-dify-action': 'remove_confirm',
                        onClick: () => {
                          confirmRemove = false;
                          void handleRemoveSingleDoc();
                        },
                      },
                      '确认从 Dify 移出？',
                    ),
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-sm',
                        disabled: busy,
                        'data-brand-dify-action': 'remove_cancel',
                        onClick: () => {
                          confirmRemove = false;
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
                      disabled: busy,
                      'data-brand-dify-action': 'remove',
                      onClick: () => {
                        confirmRemove = true;
                        draw();
                      },
                    },
                    '从 Dify 移出',
                  )
              : null,
          ),
          el(
            'div',
            { style: { display: 'flex', gap: '8px' } },
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn',
                disabled: busy,
                onClick: () => requestClose(),
              },
              '关闭',
            ),
            curMode === 'doc'
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-primary',
                    disabled: !canUploadSingle,
                    'data-brand-dify-action': 'upload_single',
                    onClick: () => void handleUploadSingleDoc(),
                  },
                  busy ? '处理中...' : [svgIcon('send', { size: 14 }), ' 确认上传至对应 Dify 知识库'],
                )
              : el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-primary',
                    disabled: !canUploadBatch,
                    'data-brand-dify-action': 'upload_batch',
                    onClick: () => void handleUploadPartitionBatch(),
                  },
                  busy ? '上传中...' : [svgIcon('send', { size: 14 }), ' 上传选中文档至对应 Dify 知识库'],
                ),
          ),
        ),
      ),
    );
    const nextBatchList = backdrop.querySelector?.('.brand-dify-batch-list');
    if (prevBatchScrollTop > 0 && nextBatchList && typeof nextBatchList.scrollTop === 'number') {
      nextBatchList.scrollTop = prevBatchScrollTop;
    }
    const nextModalBody = backdrop.querySelector?.('.dash-modal-body');
    if (prevBodyScrollTop > 0 && nextModalBody && typeof nextModalBody.scrollTop === 'number') {
      nextModalBody.scrollTop = prevBodyScrollTop;
    }
  }

  draw();
  if (curMode === 'doc') {
    void loadSingleDoc(curDocId, { useAi: false });
  } else {
    void loadPartition();
  }
  return backdrop;
}
