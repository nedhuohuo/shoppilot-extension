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
import { appendChildren, clearNode, el } from '../../shared/dom_primitives.js';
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
  onAsk,
  onJumpCitation = null,
  onClose = null,
} = {}) {
  const wrap = el('aside', { className: 'kb-qa-drawer', dataset: { role: 'kb-qa-drawer' } });

  let selectedCoreId = String(initialCoreId || '').trim();
  let asking = false;
  let errorText = '';
  let egressAck = loadEgressAck();
  let turns = []; // [{ role: 'user'|'assistant', content, ...qaResult }]

  const partitionId = partition?.partition_id || GLOBAL_KB_PARTITION_ID;
  const isGlobalOnly = partitionId === GLOBAL_KB_PARTITION_ID;
  const scopeText = isGlobalOnly
    ? '🌐 仅检索通用知识库'
    : `🔵 ${partition?.name || partitionId} + 🌐 通用知识库`;

  const noticeHost = el('div', { className: 'kb-qa-notice-host' });
  const threadEl = el('div', { className: 'kb-qa-thread' });
  const errorEl = el('div', { className: 'kb-qa-error-host' });
  const inputEl = el('textarea', {
    className: 'dash-input kb-qa-textarea',
    rows: 2,
    placeholder: '向当前知识库提问（例如：BCT0210 防水等级是多少？违禁词有哪些？）',
    onKeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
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
        turns = [];
        errorText = '';
        renderThread();
        renderError();
      },
    },
    '清空',
  );

  function renderEgressNotice() {
    clearNode(noticeHost);
    if (egressAck) return;
    noticeHost.append(
      el(
        'div',
        { className: 'kb-qa-egress-notice' },
        el(
          'span',
          null,
          '透明提示：提问时仅将命中的「允许 AI 访问」文档片段发送至你在「AI 能力与规范中心」配置的模型服务；标记为 🔒 的敏感文档绝不外发。',
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm',
            onClick: () => {
              egressAck = true;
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
    if (!errorText) return;
    errorEl.append(el('div', { className: 'dash-notice err', style: { margin: '0' } }, errorText));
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
    if (turns.length === 0 && !asking) {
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

    for (const turn of turns) {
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
      const status = turn.verificationStatus || 'VERIFIED';

      threadEl.append(
        el(
          'div',
          { className: 'kb-qa-msg is-assistant' },
          turn.noHit
            ? el('div', { className: 'kb-qa-status-pill is-nohit' }, '未检索到相关文档 · 未调用模型')
            : status === 'UNVERIFIED'
              ? el(
                  'div',
                  { className: 'kb-qa-unverified-warn' },
                  `⚠️ 引用未通过核验（已降级）：${turn.verificationReason || '请核对下方原文片段'}`,
                )
              : status === 'VERIFIED'
                ? el('div', { className: 'kb-qa-status-pill is-verified' }, `✓ 引用已核验（${cites.length} 处来源）`)
                : el('div', { className: 'kb-qa-status-pill is-nohit' }, '资料不足'),
          el('div', { className: 'kb-qa-answer-box' }, renderSafeMarkdown(turn.content)),
          cites.length > 0
            ? el(
                'div',
                { className: 'kb-cite-list' },
                el('span', { className: 'dash-muted', style: { fontSize: '11px' } }, '引用来源（点击跳转）：'),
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
                        el('span', { className: 'dash-muted', style: { fontSize: '11px' } }, src.partition_name || ''),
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
                { className: 'dash-muted dash-mono', style: { fontSize: '11px', marginTop: '4px' } },
                `${turn.modelUsed}${turn.providerHost ? ` · ${turn.providerHost}` : ''}${turn.latencyMs ? ` · ${turn.latencyMs}ms` : ''}`,
              )
            : null,
        ),
      );
    }

    if (asking) {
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
    if (!q || asking || !onAsk) return;

    const history = turns
      .filter((t) => !t.noHit)
      .slice(-6)
      .map((t) => ({ role: t.role, content: t.content }));

    turns.push({ role: 'user', content: q });
    inputEl.value = '';
    asking = true;
    errorText = '';
    sendBtn.disabled = true;
    sendBtn.textContent = '回答中...';
    renderError();
    renderThread();

    try {
      const res = await onAsk({
        question: q,
        partition_id: partitionId,
        core_id: selectedCoreId || null,
        history,
      });
      turns.push({
        role: 'assistant',
        content: res?.answer || '（未返回内容）',
        noHit: Boolean(res?.no_hit),
        verificationStatus: res?.verification_status || 'VERIFIED',
        verificationReason: res?.verification_reason || '',
        citations: Array.isArray(res?.citations) ? res.citations : [],
        retrievedSources: Array.isArray(res?.retrieved_sources) ? res.retrieved_sources : [],
        modelUsed: res?.model_used || '',
        providerHost: res?.provider_host || '',
        latencyMs: res?.latency_ms || 0,
      });
    } catch (err) {
      errorText = err?.message || String(err);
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
              selectedCoreId = e.target.value || '';
            },
          },
          el('option', { value: '', selected: !selectedCoreId }, '不限定具体商品（按分区检索）'),
          ...scopedProducts.slice(0, 50).map((p) =>
            el(
              'option',
              { value: p.core_id, selected: selectedCoreId === p.core_id },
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
        el('div', { style: { fontWeight: '700', fontSize: '14px' } }, '💬 知识库 AI 问答'),
        el('div', { className: 'kb-qa-scope-pill' }, scopeText),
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
      el('div', { className: 'kb-qa-composer-bar' }, el('span', { className: 'dash-muted', style: { fontSize: '11px' } }, '只读问答 · 严禁修改资料'), sendBtn),
    ),
  );

  renderEgressNotice();
  renderThread();
  return wrap;
}
