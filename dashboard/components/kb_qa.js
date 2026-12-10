/**
 * 知识库只读引用式 AI 问答抽屉（零 innerHTML）。
 *
 * 原则：
 * - 严格只读（绝不提供写操作卡片或自动改库按钮）；
 * - 展示当前检索分区范围（本品牌 + 通用库，或仅通用库）及数据外发透明提示；
 * - 回答附带可点击来源引用胶囊 [S1]，点击直达阅读器对应文档与高亮分段；
 * - 引用未通过确定性校验（UNVERIFIED）时显著降级标示。
 */

import { GLOBAL_KB_PARTITION_ID } from '../../shared/protocol.js';
import { appendChildren, clearNode, el, isImeComposing } from '../../shared/dom_primitives.js';
import { svgIcon } from '../../shared/icons.js';
import { formatDifyToolName, formatStreamStatusEvent } from '../../shared/dify_tool_labels.js';
import { renderSafeMarkdown } from './kb_reader.js';

const NOTICE_ACK_KEY = 'pdd_kb_ai_egress_ack_v1';

function loadEgressAck() {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(NOTICE_ACK_KEY) === '1';
  } catch {
    return false;
  }
}

function saveEgressAck() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(NOTICE_ACK_KEY, '1');
  } catch {
    // ignore
  }
}

export function renderKbQaDrawer({
  partition = null,
  products = [],
  initialCoreId = '',
  qaState = null,
  onAsk,
  onAskStream = null,
  onJumpCitation = null,
  onClose = null,
} = {}) {
  const wrap = el('aside', { className: 'kb-qa-drawer', dataset: { role: 'kb-qa-drawer' } });

  const store = qaState && typeof qaState === 'object' ? qaState : {};
  if (!Array.isArray(store.turns)) store.turns = [];
  if (typeof store.conversationId !== 'string') store.conversationId = '';
  if (typeof store.egressAck !== 'boolean') store.egressAck = loadEgressAck();
  if (typeof store.selectedCoreId !== 'string') store.selectedCoreId = String(initialCoreId || '').trim();
  if (typeof store.draftInput !== 'string') store.draftInput = '';
  if (typeof store.errorText !== 'string') store.errorText = '';

  let asking = false;

  const partitionId = partition?.partition_id || GLOBAL_KB_PARTITION_ID;
  const isGlobalOnly = partitionId === GLOBAL_KB_PARTITION_ID;
  const scopeContent = isGlobalOnly
    ? [svgIcon('book', { size: 13 }), ' 仅检索通用知识库']
    : [el('span', { className: 'sp-status-dot is-primary', 'aria-hidden': 'true' }), ` ${partition?.name || partitionId} + 🌐 通用知识库`];

  const noticeHost = el('div', { className: 'kb-qa-notice-host' });
  const threadEl = el('div', { className: 'kb-qa-thread' });
  const errorEl = el('div', { className: 'kb-qa-error-host' });
  const inputEl = el('textarea', {
    className: 'dash-input kb-qa-textarea',
    rows: 2,
    'aria-label': '向当前知识库提问',
    value: store.draftInput,
    placeholder: '向当前知识库提问（例如：BCT0210 防水等级是多少？违禁词有哪些？）',
    onInput: (e) => {
      store.draftInput = e.target.value;
    },
    onKeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) {
        e.preventDefault?.();
        void handleSend();
      }
    },
  });
  const sendBtn = el(
    'button',
    {
      type: 'button',
      className: 'dash-btn dash-btn-primary dash-btn-sm',
      onClick: () => void handleSend(),
    },
    '发送提问',
  );
  const clearBtn = el(
    'button',
    {
      type: 'button',
      className: 'dash-btn dash-btn-sm',
      onClick: () => {
        if (asking) return;
        store.turns = [];
        store.conversationId = '';
        store.errorText = '';
        renderThread();
        renderError();
      },
    },
    '清空',
  );

  function renderEgressNotice() {
    clearNode(noticeHost);
    if (store.egressAck) return;
    noticeHost.append(
      el(
        'div',
        { className: 'kb-qa-egress-notice' },
        el(
          'span',
          null,
          '透明提示：提问时仅将命中的「允许 AI 访问」文档片段发送至你在「AI 能力与规范中心」配置的模型服务；标记为「禁止 AI」的敏感文档绝不外发。',
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm',
            onClick: () => {
              store.egressAck = true;
              saveEgressAck();
              renderEgressNotice();
            },
          },
          '我知道了',
        ),
      ),
    );
  }

  function renderError() {
    clearNode(errorEl);
    if (!store.errorText) return;
    errorEl.append(el('div', { className: 'dash-notice err', style: { margin: '0' } }, store.errorText));
  }

  function renderCitationPill(cite) {
    return el(
      'button',
      {
        type: 'button',
        className: `kb-cite-pill ${cite.is_global ? 'is-global' : ''}`,
        dataset: { docId: cite.doc_id, chunkId: cite.chunk_id, tag: cite.tag },
        title: `跳转到《${cite.title}》${cite.heading_path ? ` · ${cite.heading_path}` : ''}`,
        onClick: () => onJumpCitation?.(cite),
      },
      el('span', { className: 'kb-cite-tag dash-mono' }, `[${cite.tag}]`),
      el('span', { className: 'kb-cite-title' }, `《${cite.title}》`),
      cite.heading_path ? el('span', { className: 'kb-cite-pos' }, cite.heading_path) : null,
    );
  }

  function renderThread() {
    clearNode(threadEl);
    if (store.turns.length === 0 && !asking) {
      threadEl.append(
        el(
          'div',
          { className: 'kb-qa-empty' },
          el('div', { style: { fontWeight: '600', marginBottom: '4px' } }, '只读知识库 AI 问答'),
          el(
            'div',
            { className: 'dash-muted', style: { fontSize: '12px', lineHeight: '1.55' } },
            '回答严格基于已检索到的知识库文档片段，每条事实均附可点击来源编号 [S1]；知识库未命中时直接提示未找到，不编造答案。',
          ),
        ),
      );
      return;
    }

    for (const turn of store.turns) {
      if (turn.role === 'user') {
        threadEl.append(
          el(
            'div',
            { className: 'kb-qa-msg is-user' },
            el('div', { className: 'kb-qa-user-bubble' }, turn.content),
          ),
        );
        continue;
      }

      const cites = Array.isArray(turn.citations) ? turn.citations : [];
      const retrieved = Array.isArray(turn.retrievedSources) ? turn.retrievedSources : [];
      const toolTraces = Array.isArray(turn.toolTraces) ? turn.toolTraces : [];
      const status = turn.verificationStatus || 'VERIFIED';

      threadEl.append(
        el(
          'div',
          { className: 'kb-qa-msg is-assistant' },
          turn.streaming
            ? el(
                'div',
                { className: 'ana-stream-pill' },
                el('span', { className: 'ana-stream-dot' }),
                el('span', null, turn.streamStatus || '流式检索与生成中…'),
              )
            : turn.noHit
              ? el('div', { className: 'kb-qa-status-pill is-nohit' }, '未检索到相关文档 · 未调用模型')
              : status === 'UNVERIFIED'
                ? el(
                    'div',
                    { className: 'kb-qa-unverified-warn' },
                    svgIcon('alert', { size: 14 }),
                    ` 引用未通过核验（已降级）：${turn.verificationReason || '请核对下方原文片段'}`,
                  )
                : status === 'VERIFIED'
                  ? el(
                      'div',
                      { className: 'kb-qa-status-pill is-verified' },
                      turn.engine === 'dify'
                        ? `✓ 后端 AI 实时知识库回答${toolTraces.length ? `（已调用 ${toolTraces.length} 次查库工具）` : ''}`
                        : `✓ 引用已核验（${cites.length} 处来源）`,
                    )
                  : el('div', { className: 'kb-qa-status-pill is-nohit' }, '资料不足'),
          el('div', { className: 'kb-qa-answer-box' }, renderSafeMarkdown(turn.content || '')),
          toolTraces.length > 0
            ? el(
                'div',
                { className: 'dify-trace-pills' },
                ...toolTraces.map((tr) =>
                  el('span', { className: 'dify-trace-pill' }, svgIcon('sliders', { size: 12 }), ` ${formatDifyToolName(tr.tool)}`),
                ),
              )
            : null,
          cites.length > 0
            ? el(
                'div',
                { className: 'kb-cite-list' },
                el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '引用来源（点击跳转）：'),
                ...cites.map(renderCitationPill),
              )
            : null,
          retrieved.length > 0
            ? el(
                'details',
                { className: 'kb-qa-sources-details' },
                el('summary', null, `本次检索命中的原文片段 (${retrieved.length})`),
                el(
                  'div',
                  { className: 'kb-qa-sources-list' },
                  ...retrieved.map((src) =>
                    el(
                      'div',
                      { className: 'kb-qa-source-card' },
                      el(
                        'div',
                        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
                        renderCitationPill(src),
                        el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, src.partition_name || ''),
                      ),
                      el('div', { className: 'kb-qa-source-snippet' }, src.snippet || ''),
                    ),
                  ),
                ),
              )
            : null,
          turn.modelUsed
            ? el(
                'div',
                { className: 'dash-muted dash-mono', style: { fontSize: '12px', marginTop: '4px' } },
                `${turn.modelUsed}${turn.providerHost ? ` · ${turn.providerHost}` : ''}${turn.latencyMs ? ` · ${turn.latencyMs}ms` : ''}`,
              )
            : null,
        ),
      );
    }

    if (asking && !store.turns.some((t) => t.streaming)) {
      threadEl.append(
        el(
          'div',
          { className: 'kb-qa-msg is-assistant' },
          el('div', { className: 'chat-thinking-pill' }, '正在检索知识库并核验引用...'),
        ),
      );
    }
  }

  async function handleSend() {
    const q = String(inputEl.value || '').trim();
    if (!q || asking || (!onAsk && !onAskStream)) return;

    const history = store.turns
      .filter((t) => !t.noHit && !t.streaming)
      .slice(-6)
      .map((t) => ({ role: t.role, content: t.content }));

    store.turns.push({ role: 'user', content: q });
    inputEl.value = '';
    store.draftInput = '';
    asking = true;
    store.errorText = '';
    sendBtn.disabled = true;
    sendBtn.textContent = '回答中...';
    renderError();

    const reqPayload = {
      question: q,
      partition_id: partitionId,
      core_id: store.selectedCoreId || null,
      conversation_id: store.conversationId || '',
      history,
    };

    if (typeof onAskStream === 'function') {
      const streamTurn = {
        role: 'assistant',
        content: '',
        streaming: true,
        streamStatus: '正在检索知识库…',
        noHit: false,
        verificationStatus: 'VERIFIED',
        verificationReason: '',
        citations: [],
        retrievedSources: [],
        toolTraces: [],
        engine: '',
      };
      store.turns.push(streamTurn);
      renderThread();
      let receivedAny = false;
      try {
        await onAskStream(reqPayload, {
          onEvent: (ev) => {
            if (!ev || typeof ev !== 'object') return;
            receivedAny = true;
            if (ev.type === 'status') {
              streamTurn.streamStatus = formatStreamStatusEvent(ev);
              renderThread();
            } else if (ev.type === 'tool_trace') {
              streamTurn.toolTraces.push(ev);
              renderThread();
            } else if (ev.type === 'delta') {
              streamTurn.content += String(ev.text || '');
              streamTurn.streamStatus = '流式生成中…';
              renderThread();
            } else if (ev.type === 'replace') {
              streamTurn.content = String(ev.text || '');
              renderThread();
            } else if (ev.type === 'done') {
              if (ev.conversation_id) store.conversationId = ev.conversation_id;
              if (ev.answer) streamTurn.content = ev.answer;
              streamTurn.noHit = Boolean(ev.no_hit);
              streamTurn.verificationStatus = ev.verification_status || 'VERIFIED';
              streamTurn.verificationReason = ev.verification_reason || '';
              streamTurn.citations = Array.isArray(ev.citations) ? ev.citations : [];
              streamTurn.retrievedSources = Array.isArray(ev.retrieved_sources) ? ev.retrieved_sources : [];
              if (Array.isArray(ev.tool_traces) && ev.tool_traces.length) {
                streamTurn.toolTraces = ev.tool_traces;
              }
              streamTurn.engine = ev.engine || '';
              streamTurn.modelUsed = ev.model_used || '';
              streamTurn.providerHost = ev.provider_host || '';
              streamTurn.latencyMs = ev.latency_ms || 0;
              streamTurn.streaming = false;
              streamTurn.streamStatus = '';
              renderThread();
            }
          },
        });
        if (!streamTurn.content) streamTurn.content = '（未返回内容）';
        streamTurn.streaming = false;
        streamTurn.streamStatus = '';
        asking = false;
        sendBtn.disabled = false;
        sendBtn.textContent = '发送提问';
        renderError();
        renderThread();
        return;
      } catch (err) {
        if (receivedAny || !onAsk) {
          streamTurn.streaming = false;
          streamTurn.streamStatus = '';
          store.errorText = err?.message || String(err);
          asking = false;
          sendBtn.disabled = false;
          sendBtn.textContent = '发送提问';
          renderError();
          renderThread();
          return;
        }
        const idx = store.turns.indexOf(streamTurn);
        if (idx >= 0) store.turns.splice(idx, 1);
      }
    }

    renderThread();
    try {
      const res = await onAsk(reqPayload);
      if (res?.conversation_id) store.conversationId = res.conversation_id;
      store.turns.push({
        role: 'assistant',
        content: res?.answer || '（未返回内容）',
        noHit: Boolean(res?.no_hit),
        verificationStatus: res?.verification_status || 'VERIFIED',
        verificationReason: res?.verification_reason || '',
        citations: Array.isArray(res?.citations) ? res.citations : [],
        retrievedSources: Array.isArray(res?.retrieved_sources) ? res.retrieved_sources : [],
        engine: res?.engine || '',
        modelUsed: res?.model_used || '',
        providerHost: res?.provider_host || '',
        latencyMs: res?.latency_ms || 0,
      });
    } catch (err) {
      store.errorText = err?.message || String(err);
    } finally {
      asking = false;
      sendBtn.disabled = false;
      sendBtn.textContent = '发送提问';
      renderError();
      renderThread();
    }
  }

  const scopedProducts = (Array.isArray(products) ? products : []).filter(
    (p) => isGlobalOnly || !p.brand_id || p.brand_id === partitionId,
  );
  const productSelect =
    scopedProducts.length > 0
      ? el(
          'select',
          {
            className: 'dash-select kb-qa-product-select',
            'aria-label': '关联商品（选填）',
            onChange: (e) => {
              store.selectedCoreId = e.target.value || '';
            },
          },
          el('option', { value: '', selected: !store.selectedCoreId }, '不限定具体商品（按分区检索）'),
          ...scopedProducts.slice(0, 50).map((p) =>
            el(
              'option',
              { value: p.core_id, selected: store.selectedCoreId === p.core_id },
              `${p.specific_model ? `[${p.specific_model}] ` : ''}${p.title || p.core_id}`,
            ),
          ),
        )
      : null;

  appendChildren(
    wrap,
    el(
      'div',
      { className: 'kb-qa-header' },
      el(
        'div',
        null,
        el('div', { style: { fontWeight: '700', fontSize: '14px' } }, svgIcon('message', { size: 15 }), ' 知识库 AI 问答'),
        el('div', { className: 'kb-qa-scope-pill' }, ...scopeContent),
      ),
      el(
        'div',
        { style: { display: 'flex', gap: '6px' } },
        clearBtn,
        onClose
          ? el('button', { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => onClose() }, '收起')
          : null,
      ),
    ),
    productSelect ? el('div', { className: 'kb-qa-product-row' }, productSelect) : null,
    noticeHost,
    errorEl,
    threadEl,
    el(
      'div',
      { className: 'kb-qa-composer' },
      inputEl,
      el('div', { className: 'kb-qa-composer-bar' }, el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '只读问答 · 严禁修改资料'), sendBtn),
    ),
  );

  renderEgressNotice();
  renderThread();
  return wrap;
}
