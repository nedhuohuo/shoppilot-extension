/**
 * AI 资料库交互对话管理组件（主流对话 UI + 图片多模态输入 + 队列发送 + 显著对比卡片人工确认）
 *
 * 安全红线：
 * - 零 innerHTML，纯 el() 构建；
 * - 所有对资料库的修改建议必须以对比卡片呈现，经人工勾选并点击「确认执行所选变更」后才落库；
 * - 严禁 AI 自动改价格/库存/商家编码/SKU ID 或执行删除商品、发布上架操作。
 */

import { appendChildren, clearNode, el, isImeComposing, replaceChildrenStable } from '../../shared/dom_primitives.js';
import { svgIcon } from '../../shared/icons.js';
import { openMediaLightbox } from './media_lightbox.js';

const MAX_IMAGES_PER_MSG = 4;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

const QUICK_PROMPTS = [
  {
    icon: 'check',
    title: '检查上架缺项',
    desc: '排查标题、SKU 编码与素材准备度',
    prompt: '检查当前商品还缺哪些上架准备条件',
  },
  {
    icon: 'layers',
    title: '素材筛选与归类',
    desc: '识别低质或可移入备用区的素材',
    prompt: '帮我看看哪些素材建议排除或移入备用资源区',
  },
  {
    icon: 'sparkles',
    title: '合规标题建议',
    desc: '基于客观资料生成不夸大的标题',
    prompt: '根据当前标题和来源文字，给一条合规、不夸大的商品标题建议',
  },
  {
    icon: 'chart',
    title: '三平台整理进度',
    desc: '汇总拼多多 / 淘宝 / 京东发包状态',
    prompt: '汇总资料库里所有商品的三平台整理进度',
  },
];

const ACTION_BADGE_MAP = {
  ADD: { cls: 'add', label: '+ 新增 ADD' },
  REPLACE: { cls: 'replace', label: '⇄ 替换 REPLACE' },
  MOVE_BACKUP: { cls: 'backup', label: '移入备用区' },
  EXCLUDE: { cls: 'exclude', label: '− 不采用→补充区' },
  RESTORE_USE: { cls: 'add', label: '恢复采用' },
  NEEDS_HUMAN: { cls: 'human', label: '! 需人工处理' },
  RULE_BLOCKED: { cls: 'blocked', label: '规则拦截', icon: 'ban' },
  APPLIED: { cls: 'applied', label: '✓ 已生效' },
};

function badgeForAction(action) {
  if (action.applied) return ACTION_BADGE_MAP.APPLIED;
  if (action.validator_status === 'RULE_BLOCKED') return ACTION_BADGE_MAP.RULE_BLOCKED;
  if (action.validator_status === 'NEEDS_HUMAN' || action.op === 'NEEDS_HUMAN') {
    return ACTION_BADGE_MAP.NEEDS_HUMAN;
  }
  return ACTION_BADGE_MAP[action.op] || { cls: 'replace', label: action.op || '变更' };
}

function hasDiffValue(value) {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

function resolveActionTarget(action, isHuman) {
  const scope = String(action?.target_scope || '').toLowerCase();
  const key = String(action?.target_key || '');
  const title = String(action?.title || '');

  if (scope === 'asset') {
    return { tab: 'dam', platform: '', label: isHuman ? '去素材库处理 →' : '查看素材库' };
  }
  if (scope === 'platform_draft') {
    const plat = key.split('.')[0]?.toLowerCase() || '';
    const validPlat = ['pdd', 'tb', 'jd'].includes(plat) ? plat : '';
    return { tab: 'packs', platform: validPlat, label: isHuman ? '去平台配置补填 →' : '查看平台资料包' };
  }
  if (isHuman) {
    if (/(主图|详情图|视频|素材|图片|asset)/i.test(`${title} ${key}`)) {
      return { tab: 'dam', platform: '', label: '去素材库处理 →' };
    }
    if (/(拼多多|淘宝|京东|活动价|类目|pdd|tb\.|jd\.)/i.test(`${title} ${key}`)) {
      return { tab: 'packs', platform: '', label: '去平台配置补填 →' };
    }
    return { tab: 'core', platform: '', label: '去资料库补填 →' };
  }
  return { tab: 'core', platform: '', label: '查看商品' };
}

function formatDiffVal(value) {
  if (value === undefined || value === null || value === '') return '（空）';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (typeof FileReader === 'undefined') {
      reject(new Error('当前环境不支持读取图片文件'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`读取图片失败：${file?.name || 'image'}`));
    reader.readAsDataURL(file);
  });
}

export function renderAiChat({
  products = [],
  aiConfig = null,
  chatState,
  onSendChat,
  onApplyActions,
  onOpenAiSettings,
  onOpenProduct,
  onOpenKbDoc = null,
  onRefreshContext = null,
} = {}) {
  const state = chatState || {
    coreId: '',
    messages: [],
    sending: false,
    applyingBatchId: null,
    error: '',
    queue: [],
    queuePaused: false,
    pendingImages: [],
    draftInput: '',
  };
  if (!Array.isArray(state.messages)) state.messages = [];
  if (!Array.isArray(state.queue)) state.queue = [];
  if (!Array.isArray(state.pendingImages)) state.pendingImages = [];
  if (typeof state.draftInput !== 'string') state.draftInput = '';
  if (typeof state.queuePaused !== 'boolean') state.queuePaused = false;

  const root = el('div', { className: 'chat-root' });
  const headerSlot = el('div', { className: 'chat-header-slot' });
  const noticeSlot = el('div', { className: 'chat-notice-slot' });
  const feedEl = el('div', { className: 'chat-feed' });
  const queueSlot = el('div', { className: 'chat-queue-slot' });
  const attachSlot = el('div', { className: 'chat-attach-slot' });

  const fileInputEl = el('input', {
    type: 'file',
    accept: 'image/*',
    multiple: true,
    className: 'chat-file-input-hidden',
    onChange: (e) => {
      const files = Array.from(e.target?.files || []);
      if (e.target) e.target.value = '';
      if (files.length > 0) {
        void addImageFiles(files);
      }
    },
  });

  const textareaEl = el('textarea', {
    className: 'chat-composer-textarea',
    rows: 2,
    'aria-label': '给 AI 助手发消息',
    placeholder: '给 AI 助手发消息，支持粘贴或拖拽图片（Enter 发送，Shift+Enter 换行）',
    value: state.draftInput,
    onInput: (e) => {
      state.draftInput = e.target.value;
      autoResizeTextarea();
      syncComposerControls();
    },
    onKeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) {
        e.preventDefault();
        void handleComposerSubmit();
      }
    },
    onPaste: (e) => {
      const items = Array.from(e.clipboardData?.items || []);
      const imgFiles = items
        .filter((it) => it.kind === 'file' && String(it.type || '').startsWith('image/'))
        .map((it) => it.getAsFile?.())
        .filter(Boolean);
      if (imgFiles.length > 0) {
        e.preventDefault?.();
        void addImageFiles(imgFiles);
      }
    },
  });

  const attachCountEl = el('span', { className: 'chat-attach-hint dash-muted' }, '');
  const sendBtnEl = el(
    'button',
    {
      type: 'button',
      className: 'chat-send-btn',
      onClick: () => void handleComposerSubmit(),
    },
    '发送 ↑',
  );

  const composerCardEl = el(
    'div',
    {
      className: 'chat-composer-card',
      onDragover: (e) => {
        e.preventDefault?.();
        composerCardEl.classList?.add?.('is-dragover');
      },
      onDragleave: () => {
        composerCardEl.classList?.remove?.('is-dragover');
      },
      onDrop: (e) => {
        e.preventDefault?.();
        composerCardEl.classList?.remove?.('is-dragover');
        const files = Array.from(e.dataTransfer?.files || []).filter((f) =>
          String(f.type || '').startsWith('image/'),
        );
        if (files.length > 0) {
          void addImageFiles(files);
        }
      },
    },
    attachSlot,
    textareaEl,
    el(
      'div',
      { className: 'chat-composer-toolbar' },
      el(
        'div',
        { className: 'chat-composer-tools-left' },
        fileInputEl,
        el(
          'button',
          {
            type: 'button',
            className: 'chat-tool-btn chat-img-btn',
            title: '添加图片（也支持直接 Ctrl/Cmd+V 粘贴或拖拽）',
            onClick: () => fileInputEl.click?.(),
          },
          svgIcon('layers', { size: 14 }),
          ' 图片',
        ),
        attachCountEl,
      ),
      el(
        'div',
        { className: 'chat-composer-tools-right' },
        sendBtnEl,
      ),
    ),
  );

  const dockEl = el(
    'div',
    { className: 'chat-composer-dock' },
    el('div', { className: 'chat-composer-inner' }, queueSlot, composerCardEl),
  );

  appendChildren(root, headerSlot, noticeSlot, feedEl, dockEl);

  function autoResizeTextarea() {
    if (!textareaEl?.style) return;
    textareaEl.style.height = 'auto';
    const scrollH = Number(textareaEl.scrollHeight) || 0;
    if (scrollH > 0) {
      textareaEl.style.height = `${Math.min(180, Math.max(44, scrollH))}px`;
    }
  }

  function scrollFeedToBottom() {
    if (typeof feedEl.scrollHeight === 'number') {
      feedEl.scrollTop = feedEl.scrollHeight;
    }
  }

  async function addImageFiles(files) {
    const incoming = Array.isArray(files) ? files : [];
    let skippedReason = '';
    for (const file of incoming) {
      if (state.pendingImages.length >= MAX_IMAGES_PER_MSG) {
        skippedReason = `单条消息最多附加 ${MAX_IMAGES_PER_MSG} 张图片`;
        break;
      }
      if (file?.size && file.size > MAX_IMAGE_BYTES) {
        skippedReason = `图片「${file.name || '未命名'}」超过 6MB，请压缩后再添加`;
        continue;
      }
      try {
        const dataUrl =
          typeof file?.data_url === 'string' && file.data_url.startsWith('data:image/')
            ? file.data_url
            : await readFileAsDataUrl(file);
        if (!dataUrl || !dataUrl.startsWith('data:image/')) {
          skippedReason = '仅支持常见图片格式（PNG / JPG / WebP / GIF）';
          continue;
        }
        state.pendingImages.push({
          id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: String(file?.name || `图片_${state.pendingImages.length + 1}.png`),
          mime_type: String(file?.type || file?.mime_type || 'image/png'),
          data_url: dataUrl,
        });
      } catch (err) {
        skippedReason = err?.message || '读取图片失败';
      }
    }
    if (skippedReason) {
      state.error = skippedReason;
      renderNotices();
    }
    renderAttachments();
    syncComposerControls();
  }

  function syncComposerControls() {
    const hasDraft = Boolean(String(state.draftInput || '').trim() || state.pendingImages.length > 0);
    const hasAiConfig = Boolean(aiConfig?.base_url && aiConfig?.text_model);

    if (textareaEl.value !== state.draftInput) {
      textareaEl.value = state.draftInput;
    }
    textareaEl.placeholder = state.sending
      ? 'AI 正在回复，你可继续输入或贴图并按 Enter 加入发送队列...'
      : '给 AI 助手发消息，支持粘贴或拖拽图片（Enter 发送，Shift+Enter 换行）';

    attachCountEl.textContent =
      state.pendingImages.length > 0
        ? `已附 ${state.pendingImages.length}/${MAX_IMAGES_PER_MSG} 张图片`
        : '支持粘贴 / 拖拽图片 · 修改前必出确认卡片';

    sendBtnEl.disabled = !hasDraft || !hasAiConfig;
    if (state.sending) {
      sendBtnEl.className = 'chat-send-btn is-queue';
      sendBtnEl.textContent =
        state.queue.length > 0 ? `加入队列 (${state.queue.length + 1})` : '加入队列';
    } else {
      sendBtnEl.className = 'chat-send-btn';
      sendBtnEl.textContent = '发送 ↑';
    }
  }

  async function handleComposerSubmit(explicitText = null, explicitImages = null) {
    const text = String(explicitText !== null ? explicitText : state.draftInput).trim();
    const images =
      Array.isArray(explicitImages)
        ? explicitImages
        : state.pendingImages.map((img) => ({ ...img }));

    if (!text && images.length === 0) return;

    if (explicitText === null) {
      state.draftInput = '';
      state.pendingImages = [];
      textareaEl.value = '';
      autoResizeTextarea();
      renderAttachments();
    }

    const item = {
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      text,
      images,
      createdAt: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    };

    if (state.sending) {
      state.queue.push(item);
      state.queuePaused = false;
      renderQueue();
      syncComposerControls();
      return;
    }

    await executeTurn(item);
  }

  async function drainQueueIfReady() {
    if (state.sending || state.queuePaused || state.queue.length === 0) return;
    const next = state.queue.shift();
    renderQueue();
    if (next) {
      await executeTurn(next);
    }
  }

  async function executeTurn(item) {
    state.error = '';
    state.queuePaused = false;
    state.messages.push({
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      role: 'user',
      content: item.text,
      images: Array.isArray(item.images) ? item.images : [],
      createdAt: item.createdAt || new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    });
    state.sending = true;
    renderHeader();
    renderNotices();
    renderFeed();
    renderQueue();
    syncComposerControls();
    scrollFeedToBottom();

    let hadError = false;
    try {
      const apiMessages = state.messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => {
          const payload = { role: m.role, content: m.content || '' };
          if (m.role === 'user' && Array.isArray(m.images) && m.images.length > 0) {
            payload.images = m.images.map((img) => ({
              data_url: img.data_url,
              name: img.name || '',
            }));
          }
          return payload;
        });

      const res = await onSendChat?.({
        messages: apiMessages,
        core_id: state.coreId || null,
      });

      const actions = Array.isArray(res?.actions) ? res.actions : [];
      const defaultSelected = actions
        .filter((a) => a.validator_status === 'PASS' && a.selectable && !a.applied)
        .map((a) => a.action_id);

      state.messages.push({
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        role: 'assistant',
        content: res?.reply || '（模型未返回文本内容）',
        batchId: res?.batch_id || '',
        actions,
        knowledgeSources: Array.isArray(res?.knowledge_sources) ? res.knowledge_sources : [],
        selectedIds: new Set(defaultSelected),
        modelUsed: res?.model_used || '',
        latencyMs: res?.latency_ms ?? null,
        applyNotice: '',
        createdAt: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      });
    } catch (error) {
      hadError = true;
      state.error = error?.message || String(error);
      if (state.queue.length > 0) {
        state.queuePaused = true;
      }
    } finally {
      state.sending = false;
      renderHeader();
      renderNotices();
      renderFeed();
      renderQueue();
      syncComposerControls();
      scrollFeedToBottom();
    }

    if (!hadError && state.queue.length > 0 && !state.queuePaused) {
      await drainQueueIfReady();
    }
  }

  async function handleApplyBatch(msg) {
    if (!msg?.batchId || state.applyingBatchId) return;
    const confirmed = [...(msg.selectedIds || [])].filter((id) => {
      const act = (msg.actions || []).find((a) => a.action_id === id);
      return act && act.validator_status === 'PASS' && act.selectable && !act.applied;
    });
    if (confirmed.length === 0) return;

    state.applyingBatchId = msg.batchId;
    state.error = '';
    renderNotices();
    renderFeed();
    try {
      const res = await onApplyActions?.({
        batch_id: msg.batchId,
        confirmed_action_ids: confirmed,
      });
      const updated = Array.isArray(res?.actions) ? res.actions : null;
      if (updated) {
        msg.actions = updated;
      } else {
        const appliedSet = new Set(res?.applied_ids || confirmed);
        for (const a of msg.actions || []) {
          if (appliedSet.has(a.action_id)) {
            a.applied = true;
            a.selectable = false;
          }
        }
      }
      msg.selectedIds = new Set();
      msg.applyNotice = `已人工确认并生效 ${res?.applied_count ?? confirmed.length} 项资料库变更`;
    } catch (error) {
      state.error = `执行变更失败：${error?.message || error}`;
    } finally {
      state.applyingBatchId = null;
      renderNotices();
      renderFeed();
    }
  }

  function renderActionCards(msg) {
    const actions = Array.isArray(msg.actions) ? msg.actions : [];
    if (actions.length === 0) return null;

    if (!(msg.selectedIds instanceof Set)) {
      msg.selectedIds = new Set();
    }

    const pendingPassCount = actions.filter(
      (a) => a.validator_status === 'PASS' && a.selectable && !a.applied,
    ).length;
    const appliedCount = actions.filter((a) => Boolean(a.applied)).length;
    const humanCount = actions.filter(
      (a) => !a.applied && (a.validator_status === 'NEEDS_HUMAN' || a.op === 'NEEDS_HUMAN'),
    ).length;
    const blockedCount = actions.filter(
      (a) => !a.applied && a.validator_status === 'RULE_BLOCKED',
    ).length;

    const selectedCount = [...msg.selectedIds].filter((id) => {
      const act = actions.find((a) => a.action_id === id);
      return act && act.validator_status === 'PASS' && act.selectable && !act.applied;
    }).length;
    const isApplying = state.applyingBatchId === msg.batchId;

    let headerTitle = `AI 变更建议对比卡片（共 ${actions.length} 项 · 人工确认后生效）`;
    if (pendingPassCount > 0 && pendingPassCount < actions.length) {
      headerTitle = `AI 变更建议对比卡片（共 ${actions.length} 项 · ${pendingPassCount} 项可勾选确认生效）`;
    } else if (pendingPassCount === 0) {
      if (appliedCount > 0 && humanCount === 0 && blockedCount === 0) {
        headerTitle = `AI 变更对比卡片（共 ${actions.length} 项 · 已人工确认生效）`;
      } else if (humanCount > 0 && blockedCount === 0 && appliedCount === 0) {
        headerTitle = `需人工核对与补填提醒（共 ${humanCount} 项 · 仅提示，不自动写入）`;
      } else if (blockedCount > 0 && humanCount === 0 && appliedCount === 0) {
        headerTitle = `安全规则拦截记录（共 ${blockedCount} 项 · 均已拦截，未修改资料库）`;
      } else {
        headerTitle = `AI 建议与核对提示（共 ${actions.length} 项）`;
      }
    }

    return el(
      'div',
      { className: 'chat-actions-box' },
      el(
        'div',
        { className: 'chat-actions-header' },
        el('span', { style: { fontWeight: '600' } }, headerTitle),
        msg.applyNotice ? el('span', { className: 'dash-tag tag-ok' }, msg.applyNotice) : null,
      ),
      el(
        'div',
        { className: 'chat-actions-list' },
        ...actions.map((action) => {
          const badge = badgeForAction(action);
          const isHuman =
            !action.applied &&
            (action.validator_status === 'NEEDS_HUMAN' || action.op === 'NEEDS_HUMAN');
          const isBlocked = !action.applied && action.validator_status === 'RULE_BLOCKED';
          const canSelect = action.validator_status === 'PASS' && action.selectable && !action.applied;
          const checked = canSelect && msg.selectedIds.has(action.action_id);
          const target = resolveActionTarget(action, isHuman);
          const hasBefore = hasDiffValue(action.before_value);
          const hasAfter = hasDiffValue(action.after_value);

          const titleWrap = canSelect
            ? el(
                'label',
                { className: 'chat-diff-check' },
                el('input', {
                  type: 'checkbox',
                  checked,
                  disabled: isApplying,
                  onChange: (e) => {
                    if (e.target.checked) {
                      msg.selectedIds.add(action.action_id);
                    } else {
                      msg.selectedIds.delete(action.action_id);
                    }
                    renderFeed();
                  },
                }),
                el(
                  'span',
                  { className: `chat-op-badge op-${badge.cls}` },
                  badge.icon ? svgIcon(badge.icon, { size: 12 }) : null,
                  badge.icon ? ` ${badge.label}` : badge.label,
                ),
                el('span', { className: 'chat-diff-title' }, action.title || action.target_key),
              )
            : el(
                'div',
                { className: 'chat-diff-check is-static' },
                el(
                  'span',
                  { className: `chat-op-badge op-${badge.cls}` },
                  badge.icon ? svgIcon(badge.icon, { size: 12 }) : null,
                  badge.icon ? ` ${badge.label}` : badge.label,
                ),
                el('span', { className: 'chat-diff-title' }, action.title || action.target_key),
              );

          let cardBody = null;
          if (isHuman) {
            cardBody = el(
              'div',
              { className: 'chat-human-box' },
              el('div', { className: 'chat-human-box-label' }, action.validator_reason || '需人工在资料库中核对或补填'),
              action.rationale
                ? el('div', { className: 'chat-human-box-text' }, action.rationale)
                : null,
              hasBefore || hasAfter
                ? el(
                    'div',
                    { className: 'chat-human-refs' },
                    hasBefore
                      ? el(
                          'div',
                          { className: 'chat-human-ref-item' },
                          el('span', { className: 'chat-human-ref-label' }, '当前库内：'),
                          el('span', { className: 'dash-mono' }, formatDiffVal(action.before_value)),
                        )
                      : null,
                    hasAfter
                      ? el(
                          'div',
                          { className: 'chat-human-ref-item' },
                          el('span', { className: 'chat-human-ref-label' }, '参考核对值：'),
                          el('span', { className: 'dash-mono' }, formatDiffVal(action.after_value)),
                        )
                      : null,
                  )
                : null,
            );
          } else if (isBlocked) {
            cardBody = el(
              'div',
              { className: 'chat-blocked-body' },
              el(
                'div',
                { className: 'chat-blocked-box' },
                el('div', { className: 'chat-blocked-box-label' }, '确定性安全规则拦截'),
                el(
                  'div',
                  { className: 'chat-diff-reason' },
                  action.validator_reason || '该建议违反安全边界，已被系统强制拦截。',
                ),
                action.rationale
                  ? el('div', { className: 'dash-muted', style: { fontSize: '12px', marginTop: '4px' } }, action.rationale)
                  : null,
              ),
              hasBefore || hasAfter
                ? el(
                    'div',
                    { className: 'chat-diff-grid' },
                    el(
                      'div',
                      { className: 'chat-diff-col col-before' },
                      el('div', { className: 'chat-diff-col-label' }, '原内容'),
                      el('div', { className: 'chat-diff-val' }, formatDiffVal(action.before_value)),
                    ),
                    el(
                      'div',
                      { className: 'chat-diff-col col-after' },
                      el('div', { className: 'chat-diff-col-label' }, '被拦截的建议值'),
                      el('div', { className: 'chat-diff-val' }, formatDiffVal(action.after_value)),
                    ),
                  )
                : null,
            );
          } else {
            cardBody = el(
              'div',
              { className: 'chat-diff-body' },
              action.rationale
                ? el('div', { className: 'dash-muted', style: { fontSize: '12px' } }, action.rationale)
                : null,
              el(
                'div',
                { className: 'chat-diff-grid' },
                el(
                  'div',
                  { className: 'chat-diff-col col-before' },
                  el('div', { className: 'chat-diff-col-label' }, '变更前 (Before)'),
                  el('div', { className: 'chat-diff-val' }, formatDiffVal(action.before_value)),
                ),
                el(
                  'div',
                  { className: 'chat-diff-col col-after' },
                  el('div', { className: 'chat-diff-col-label' }, '变更后 (After)'),
                  el('div', { className: 'chat-diff-val' }, formatDiffVal(action.after_value)),
                ),
              ),
            );
          }

          return el(
            'div',
            { className: `chat-diff-card card-${badge.cls}` },
            el(
              'div',
              { className: 'chat-diff-top' },
              titleWrap,
              action.core_id
                ? el(
                    'button',
                    {
                      type: 'button',
                      className: isHuman ? 'dash-btn dash-btn-sm dash-btn-human' : 'dash-btn dash-btn-sm',
                      onClick: () => onOpenProduct?.(action.core_id, target.tab, target.platform),
                    },
                    target.label,
                  )
                : null,
            ),
            cardBody,
          );
        }),
      ),
      pendingPassCount > 0
        ? el(
            'div',
            { className: 'chat-actions-footer' },
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-primary dash-btn-sm',
                disabled: selectedCount === 0 || isApplying,
                onClick: () => void handleApplyBatch(msg),
              },
              isApplying ? '正在执行变更...' : `确认执行所选变更 (${selectedCount})`,
            ),
            el(
              'span',
              { className: 'dash-muted', style: { fontSize: '12px' } },
              '仅执行已勾选且通过安全校验的变更，原件永不物理删除。',
            ),
          )
        : humanCount > 0 && appliedCount === 0
          ? el(
              'div',
              { className: 'chat-actions-footer-note dash-muted' },
              '以上事项涉及商家编码、价格或库存等核心业务事实，按安全规范不自动写入；请点击右侧「去资料库补填 →」在商品维护页手工核对保存。',
            )
          : null,
    );
  }

  function renderHeader() {
    clearNode(headerSlot);
    const hasAiConfig = Boolean(aiConfig?.base_url && aiConfig?.text_model);
    const scopeSelect = el(
      'select',
      {
        className: 'dash-select chat-scope-select',
        'aria-label': '选择对话商品范围',
        value: state.coreId || '',
        onChange: (e) => {
          state.coreId = e.target.value;
          renderHeader();
        },
      },
      el('option', { value: '', selected: !state.coreId }, `整个资料库（${products.length} 个商品）`),
      ...products.map((p) => {
        const cid = p.core_id || p.id;
        const modelPrefix = p.specific_model ? `[${p.specific_model}] ` : '';
        const label = `${modelPrefix}${(p.title || '未命名商品').slice(0, 32)}`;
        return el('option', { value: cid, selected: state.coreId === cid }, label);
      }),
    );

    appendChildren(
      headerSlot,
      el(
        'div',
        { className: 'chat-topbar-slim' },
        el(
          'div',
          { className: 'chat-topbar-left' },
          el('span', { className: 'chat-brand-title' }, svgIcon('sparkles', { size: 15 }), ' AI 资料库助手'),
          scopeSelect,
          state.coreId
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  onClick: () => onOpenProduct?.(state.coreId, 'core'),
                },
                '打开商品',
              )
            : null,
        ),
        el(
          'div',
          { className: 'chat-topbar-right' },
          hasAiConfig
            ? el('span', { className: 'dash-tag tag-ok dash-mono' }, aiConfig.text_model)
            : el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  onClick: () => onOpenAiSettings?.(),
                },
                svgIcon('alert', { size: 14 }),
                ' 去配置 AI',
              ),
          onRefreshContext
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  onClick: () => void onRefreshContext(),
                },
                '刷新上下文',
              )
            : null,
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              disabled: state.sending || (state.messages.length === 0 && state.queue.length === 0),
              onClick: () => {
                state.messages = [];
                state.queue = [];
                state.queuePaused = false;
                state.error = '';
                renderHeader();
                renderNotices();
                renderFeed();
                renderQueue();
                syncComposerControls();
              },
            },
            '新对话',
          ),
        ),
      ),
    );
  }

  function renderNotices() {
    clearNode(noticeSlot);
    const hasAiConfig = Boolean(aiConfig?.base_url && aiConfig?.text_model);
    if (!hasAiConfig) {
      noticeSlot.appendChild(
        el(
          'div',
          { className: 'dash-notice err chat-inline-notice' },
          '尚未配置 OpenAI 兼容 AI 接口（Base URL / API Key / 模型），请先前往左侧「AI 能力与规范中心」保存配置后再开始对话。',
        ),
      );
    }
    if (state.error) {
      noticeSlot.appendChild(
        el('div', { className: 'dash-notice err chat-inline-notice' }, state.error),
      );
    }
  }

  function renderAttachments() {
    clearNode(attachSlot);
    if (state.pendingImages.length === 0) return;

    const lbItems = state.pendingImages.map((img) => ({
      type: 'image',
      url: img.data_url,
      title: img.name,
    }));

    attachSlot.appendChild(
      el(
        'div',
        { className: 'chat-attach-strip' },
        ...state.pendingImages.map((img, idx) =>
          el(
            'div',
            { className: 'chat-attach-chip', dataset: { imageId: img.id } },
            el('img', {
              src: img.data_url,
              alt: img.name,
              className: 'chat-attach-thumb is-zoomable',
              role: 'button',
              tabindex: '0',
              'aria-label': `放大查看 ${img.name}`,
              title: `${img.name}（点击放大）`,
              onClick: () => openMediaLightbox({ items: lbItems, startIndex: idx }),
              onKeydown: (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault?.();
                  openMediaLightbox({ items: lbItems, startIndex: idx });
                }
              },
            }),
            el(
              'button',
              {
                type: 'button',
                className: 'chat-attach-remove',
                'aria-label': `移除 ${img.name}`,
                onClick: () => {
                  state.pendingImages = state.pendingImages.filter((x) => x.id !== img.id);
                  renderAttachments();
                  syncComposerControls();
                },
              },
              '×',
            ),
          ),
        ),
      ),
    );
  }

  function renderQueue() {
    clearNode(queueSlot);
    if (state.queue.length === 0) return;

    queueSlot.appendChild(
      el(
        'div',
        { className: 'chat-queue-bar' },
        el(
          'div',
          { className: 'chat-queue-head' },
          el(
            'span',
            { className: 'chat-queue-title' },
            svgIcon('history', { size: 13 }),
            state.queuePaused
              ? ` 队列已暂停（剩余 ${state.queue.length} 条）`
              : ` 待发送队列（${state.queue.length} 条 · 当前回复结束后自动依次发送）`,
          ),
          el(
            'div',
            { className: 'chat-queue-head-btns' },
            state.queuePaused && !state.sending
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-primary dash-btn-sm',
                    onClick: () => {
                      state.queuePaused = false;
                      void drainQueueIfReady();
                    },
                  },
                  '继续发送',
                )
              : null,
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm',
                onClick: () => {
                  state.queue = [];
                  state.queuePaused = false;
                  renderQueue();
                  syncComposerControls();
                },
              },
              '清空队列',
            ),
          ),
        ),
        el(
          'div',
          { className: 'chat-queue-list' },
          ...state.queue.map((q, idx) =>
            el(
              'div',
              { className: 'chat-queue-item', dataset: { queueId: q.id } },
              el('span', { className: 'chat-queue-idx dash-mono' }, `#${idx + 1}`),
              el(
                'span',
                { className: 'chat-queue-text' },
                q.text || '（仅图片消息）',
              ),
              q.images?.length
                ? el('span', { className: 'dash-tag' }, svgIcon('layers', { size: 12 }), ` ${q.images.length} 张`)
                : null,
              el(
                'button',
                {
                  type: 'button',
                  className: 'chat-queue-del',
                  'aria-label': '取消此排队消息',
                  onClick: () => {
                    state.queue = state.queue.filter((x) => x.id !== q.id);
                    if (state.queue.length === 0) state.queuePaused = false;
                    renderQueue();
                    syncComposerControls();
                  },
                },
                '×',
              ),
            ),
          ),
        ),
      ),
    );
  }

  function renderFeed() {
    const inner = el(
      'div',
      { className: 'chat-feed-inner' },
      state.messages.length === 0
        ? el(
            'div',
            { className: 'chat-hero' },
            el('div', { className: 'chat-hero-icon', 'aria-hidden': 'true' }, svgIcon('sparkles', { size: 22 })),
            el('h2', { className: 'chat-hero-title' }, '有什么可以帮你整理资料库？'),
            el(
              'p',
              { className: 'chat-hero-sub dash-muted' },
              '支持发文字或粘贴/拖拽商品截图、清单图片；所有修改均先出对比卡片，人工勾选确认后才会落库。',
            ),
            el(
              'div',
              { className: 'chat-prompt-grid' },
              ...QUICK_PROMPTS.map((q) =>
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'chat-prompt-card',
                    onClick: () => void handleComposerSubmit(q.prompt, []),
                  },
                  el('span', { className: 'chat-prompt-icon', 'aria-hidden': 'true' }, svgIcon(q.icon, { size: 16 })),
                  el(
                    'div',
                    { className: 'chat-prompt-body' },
                    el('div', { className: 'chat-prompt-title' }, q.title),
                    el('div', { className: 'chat-prompt-desc dash-muted' }, q.desc),
                  ),
                ),
              ),
            ),
          )
        : null,
      ...state.messages.map((msg) => {
        const isUser = msg.role === 'user';
        const msgImages = Array.isArray(msg.images) ? msg.images : [];
        const imgLbItems = msgImages.map((img) => ({
          type: 'image',
          url: img.data_url,
          title: img.name || '对话图片',
        }));

        if (isUser) {
          return el(
            'div',
            { className: 'chat-turn is-user' },
            el(
              'div',
              { className: 'chat-user-bubble' },
              msgImages.length > 0
                ? el(
                    'div',
                    { className: 'chat-msg-images' },
                    ...msgImages.map((img, idx) =>
                      el('img', {
                        src: img.data_url,
                        alt: img.name || `图片 ${idx + 1}`,
                        className: 'chat-msg-thumb is-zoomable',
                        role: 'button',
                        tabindex: '0',
                        'aria-label': `放大查看 ${img.name || `图片 ${idx + 1}`}`,
                        onClick: () => openMediaLightbox({ items: imgLbItems, startIndex: idx }),
                        onKeydown: (e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault?.();
                            openMediaLightbox({ items: imgLbItems, startIndex: idx });
                          }
                        },
                      }),
                    ),
                  )
                : null,
              msg.content ? el('div', { className: 'chat-bubble-text' }, msg.content) : null,
            ),
          );
        }

        return el(
          'div',
          { className: 'chat-turn is-assistant' },
          el('div', { className: 'chat-ai-avatar', 'aria-hidden': 'true' }, svgIcon('sparkles', { size: 14 })),
          el(
            'div',
            { className: 'chat-ai-body' },
            el('div', { className: 'chat-bubble-text' }, msg.content),
            Array.isArray(msg.knowledgeSources) && msg.knowledgeSources.length > 0
              ? el(
                  'div',
                  { className: 'kb-cite-list', style: { marginTop: '6px' } },
                  el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, svgIcon('book', { size: 13 }), ' 参考知识库：'),
                  ...msg.knowledgeSources.map((src) =>
                    el(
                      'button',
                      {
                        type: 'button',
                        className: `kb-cite-pill ${src.is_global ? 'is-global' : ''}`,
                        title: `打开知识文档《${src.title}》`,
                        onClick: () => onOpenKbDoc?.(src),
                      },
                      el('span', { className: 'kb-cite-tag dash-mono' }, `[${src.tag}]`),
                      el('span', { className: 'kb-cite-title' }, `《${src.title}》`),
                    ),
                  ),
                )
              : null,
            renderActionCards(msg),
            el(
              'div',
              { className: 'chat-bubble-meta dash-muted dash-mono' },
              `AI${msg.modelUsed ? ` · ${msg.modelUsed}` : ''}${msg.latencyMs != null ? ` · ${(msg.latencyMs / 1000).toFixed(1)}s` : ''} · ${msg.createdAt || ''}`,
            ),
          ),
        );
      }),
      state.sending
        ? el(
            'div',
            { className: 'chat-turn is-assistant is-thinking' },
            el('div', { className: 'chat-ai-avatar', 'aria-hidden': 'true' }, svgIcon('sparkles', { size: 14 })),
            el(
              'div',
              { className: 'chat-ai-body' },
              el(
                'div',
                { className: 'chat-thinking-pill' },
                el('span', { className: 'chat-thinking-dots' }, '●●●'),
                el('span', null, '正在分析资料库上下文并生成建议...'),
              ),
            ),
          )
        : null,
    );

    replaceChildrenStable(feedEl, inner);
  }

  renderHeader();
  renderNotices();
  renderFeed();
  renderAttachments();
  renderQueue();
  syncComposerControls();
  return root;
}
