/**
 * AI 店铺经营分析场景组件（零 innerHTML，纯 DOM 构建）。
 *
 * 核心原则：
 * - 数据缺口横幅始终由后端 completeness 驱动、顶部固定展示且不可折叠；
 * - 所有回答数字由后端校验渲染，受缺口影响的数字带 ⚠ 标注，下方提供指标溯源明细；
 * - 严重缺失（核心数据源覆盖 < 80%）时后端不调用 AI，直接给出缺口与补采集跳转入口。
 */

import { el } from '../../shared/dom_primitives.js';

export const QUICK_DATE_PRESETS = Object.freeze([7, 14, 30]);

export function computeQuickDateRange(days, anchorToday = '') {
  const n = Math.max(1, Number(days) || 7);
  let baseMs;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(anchorToday || ''))) {
    const [y, m, d] = anchorToday.split('-').map(Number);
    baseMs = Date.UTC(y, m - 1, d) - 86400000; // 截止昨天，避免含今日未落盘缺口
  } else {
    const nowUtc8 = Date.now() + 8 * 3600000;
    const dt = new Date(nowUtc8);
    baseMs = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()) - 86400000;
  }
  const endDt = new Date(baseMs);
  const startDt = new Date(baseMs - (n - 1) * 86400000);
  const fmt = (d) =>
    `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  return { startDate: fmt(startDt), endDate: fmt(endDt) };
}

export function detectActiveDatePreset(startDate, endDate, anchorToday = '') {
  const s = String(startDate || '').trim();
  const e = String(endDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !/^\d{4}-\d{2}-\d{2}$/.test(e)) return null;
  for (const days of QUICK_DATE_PRESETS) {
    const expected = computeQuickDateRange(days, anchorToday);
    if (expected.startDate === s && expected.endDate === e) return days;
  }
  return null;
}

export const ANALYTICS_SCENES = Object.freeze([
  { key: 'brief', label: '📋 经营总结 / 周报' },
  { key: 'refund', label: '↩️ 退货归因' },
  { key: 'promo', label: '📈 推广效率' },
  { key: 'item', label: '📦 单品诊断' },
  { key: 'plan', label: '🎯 推广计划' },
  { key: 'free', label: '💬 自由提问' },
]);

export const ANALYTICS_QUICK_PROMPTS = Object.freeze([
  {
    label: '总结本期利润与退货率',
    scene: 'brief',
    question: '请用简洁要点总结本期全店利润、发货前秒退率、发货后真实退货率和主要亏钱单品，并给出优先人工调整建议。',
  },
  {
    label: '生成本周经营周报',
    scene: 'brief',
    question: '生成本周经营周报',
  },
  {
    label: '高退货单品与原因拆解',
    scene: 'refund',
    question: '拆解本期发货前秒退与发货后真实退货率，找出退货最高的单品和主要原因。',
  },
  {
    label: '推广 ROI 与保本线诊断',
    scene: 'promo',
    question: '对比各单品推广 ROI 与保本 ROI、全站费比，哪些推广在亏钱、哪些值得放量？',
  },
  {
    label: '近 30 天单品盈亏排行',
    scene: 'item',
    question: '近30天哪些单品最赚钱、哪些单品在亏损？分别是什么原因导致的？',
  },
]);

export function createAnalyticsChatState(overrides = {}) {
  return {
    shopKey: '',
    startDate: '',
    endDate: '',
    scene: 'brief',
    defaultGrossMarginRate: 0.4,
    marginSaving: false,
    conversationKey: '',
    dataVersion: '',
    completeness: null,
    completenessLoading: false,
    completenessError: '',
    draft: '',
    sending: false,
    error: '',
    messages: [],
    expandedCitations: {}, // msgIdx -> boolean
    ...overrides,
  };
}

function renderWarnSpans(text) {
  const nodes = [];
  const src = String(text || '');
  const warnRe = /(⚠（[^）]+）|⚠)/g;
  let last = 0;
  let m;
  while ((m = warnRe.exec(src)) !== null) {
    if (m.index > last) nodes.push(src.slice(last, m.index));
    nodes.push(el('span', { className: 'ana-warn-mark', title: '该指标受上方数据缺口影响' }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < src.length) nodes.push(src.slice(last));
  return nodes;
}

function renderInlineMarkdown(text) {
  const nodes = [];
  const src = String(text || '');
  // 支持 **加粗**、`代码`、以及 ⚠（受第N项影响） 高亮（即使嵌套在 **...** 内也能高亮）
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let m;
  while ((m = tokenRe.exec(src)) !== null) {
    if (m.index > last) {
      nodes.push(...renderWarnSpans(src.slice(last, m.index)));
    }
    const tok = m[0];
    if (tok.startsWith('**') && tok.endsWith('**')) {
      nodes.push(el('strong', null, ...renderWarnSpans(tok.slice(2, -2))));
    } else if (tok.startsWith('`') && tok.endsWith('`')) {
      nodes.push(el('code', { className: 'dash-mono ana-code' }, tok.slice(1, -1)));
    }
    last = m.index + tok.length;
  }
  if (last < src.length) nodes.push(...renderWarnSpans(src.slice(last)));
  return nodes;
}

export function renderMarkdownBlocks(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let listItems = [];
  let listType = null;

  const flushList = () => {
    if (!listItems.length) return;
    blocks.push(el(listType === 'ol' ? 'ol' : 'ul', { className: 'ana-md-list' }, ...listItems));
    listItems = [];
    listType = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      continue;
    }
    const hMatch = /^(#{1,4})\s+(.*)$/.exec(line);
    if (hMatch) {
      flushList();
      const level = Math.min(4, Math.max(2, hMatch[1].length + 1));
      blocks.push(el(`h${level}`, { className: 'ana-md-heading' }, ...renderInlineMarkdown(hMatch[2])));
      continue;
    }
    const ulMatch = /^[-*•]\s+(.*)$/.exec(line);
    if (ulMatch) {
      if (listType && listType !== 'ul') flushList();
      listType = 'ul';
      listItems.push(el('li', null, ...renderInlineMarkdown(ulMatch[1])));
      continue;
    }
    const olMatch = /^\d+\.\s+(.*)$/.exec(line);
    if (olMatch) {
      if (listType && listType !== 'ol') flushList();
      listType = 'ol';
      listItems.push(el('li', null, ...renderInlineMarkdown(olMatch[1])));
      continue;
    }
    if (line.startsWith('>')) {
      flushList();
      blocks.push(el('blockquote', { className: 'ana-md-quote' }, ...renderInlineMarkdown(line.replace(/^>\s*/, ''))));
      continue;
    }
    flushList();
    blocks.push(el('p', { className: 'ana-md-p' }, ...renderInlineMarkdown(line)));
  }
  flushList();
  return el('div', { className: 'ana-md-body' }, ...blocks);
}

function actionLabelForSource(sourceId) {
  if (!sourceId) return '';
  if (sourceId === 'costs') return '去补录成本';
  if (sourceId.endsWith('.orders')) return '去采集订单';
  if (sourceId.endsWith('.refunds')) return '去采集售后';
  if (sourceId.endsWith('.promo')) return '去采集推广';
  return '去补齐数据';
}

/**
 * 不可折叠的数据完整性横幅（供经营利润页和 AI 经营分析页复用）。
 */
export function renderCompletenessBanner(
  completeness,
  { onFixGap = null, onApplyOverlapRange = null, compact = false } = {},
) {
  if (!completeness || typeof completeness !== 'object') return null;
  const level = String(completeness.level || 'complete');
  const gaps = Array.isArray(completeness.gaps) ? completeness.gaps : [];

  if (level === 'complete' && gaps.length === 0) {
    if (compact) return null;
    return el(
      'div',
      { className: 'ana-gap-banner tone-complete', 'data-completeness-level': 'complete' },
      el('span', { className: 'ana-gap-badge tone-complete' }, '🟢 数据完整'),
      el('span', { className: 'ana-gap-title' }, '所选区间内的核心订单、推广与售后数据均已覆盖。'),
    );
  }

  const isSevere = level === 'severe';
  const badgeText = isSevere ? '🔴 数据严重缺失（已暂停 AI 生成）' : '🟡 数据部分缺失（结论带 ⚠ 标注）';
  const tone = isSevere ? 'severe' : 'partial';
  const overlap = completeness.available_overlap;
  const showOverlapBtn =
    Boolean(onApplyOverlapRange && overlap?.start && overlap?.end) &&
    (isSevere || gaps.some((g) => g.kind === 'promo_missing' || g.kind === 'orders_missing')) &&
    (overlap.start !== completeness.range_start || overlap.end !== completeness.range_end);
  const shortSpan = overlap?.start && overlap?.end ? `${overlap.start.slice(5)}~${overlap.end.slice(5)}` : '';

  return el(
    'div',
    {
      className: `ana-gap-banner tone-${tone}`,
      'data-completeness-level': level,
      'data-gap-count': String(gaps.length),
    },
    el(
      'div',
      { className: 'ana-gap-head' },
      el('span', { className: `ana-gap-badge tone-${tone}` }, badgeText),
      completeness.blocking_reason
        ? el('span', { className: 'ana-gap-reason' }, completeness.blocking_reason)
        : el('span', { className: 'ana-gap-reason' }, `共检测到 ${gaps.length} 项缺口，以下缺口不可隐藏：`),
      showOverlapBtn
        ? el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-primary dash-btn-sm',
              onClick: () => onApplyOverlapRange(overlap),
            },
            `改看已齐区间 ${shortSpan}（${overlap.days || ''}天）`,
          )
        : null,
    ),
    el(
      'ol',
      { className: 'ana-gap-list' },
      ...gaps.map((g, idx) => {
        const btnLabel = actionLabelForSource(g.action_source_id);
        return el(
          'li',
          { className: 'ana-gap-item', 'data-gap-id': g.id || `g${idx + 1}` },
          el('span', { className: 'ana-gap-text' }, g.text || ''),
          onFixGap && btnLabel
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-sm',
                  onClick: () => onFixGap(g),
                },
                btnLabel,
              )
            : null,
        );
      }),
    ),
  );
}

function renderMessageCard(msg, idx, { expandedCitations, onToggleCitations, onFixGap, onApplyOverlapRange }) {
  if (msg.role === 'user') {
    return el(
      'div',
      { className: 'ana-msg is-user' },
      el('div', { className: 'ana-msg-meta' }, `你 · ${msg.sceneLabel || ''}`),
      el('div', { className: 'ana-msg-bubble is-user' }, msg.text || ''),
    );
  }

  const citations = Array.isArray(msg.citations) ? msg.citations : [];
  const violations = Array.isArray(msg.violations) ? msg.violations : [];
  const citeOpen = Boolean(expandedCitations?.[idx]);
  const engineLabel =
    msg.engine === 'dify'
      ? 'Dify 经营分析'
      : msg.engine === 'byok'
        ? '内置 AI 兜底'
        : msg.engine === 'blocked_severe_gap'
          ? '完整性拦截（未调用 AI）'
          : msg.engine || '分析引擎';
  const rangeText = msg.range?.start
    ? `${msg.range.start} ~ ${msg.range.end}${msg.range_source === 'question' ? '（识别自提问）' : '（页面日期）'}`
    : '';

  return el(
    'div',
    { className: 'ana-msg is-assistant', 'data-engine': msg.engine || '' },
    el(
      'div',
      { className: 'ana-msg-meta' },
      el('span', null, `📊 ${engineLabel}`),
      rangeText ? el('span', { className: 'dash-muted dash-mono' }, ` · ${rangeText}`) : null,
      msg.data_version ? el('span', { className: 'dash-muted' }, ` · 数据版本 ${String(msg.data_version).slice(0, 16).replace('T', ' ')}`) : null,
    ),
    el(
      'div',
      { className: 'ana-msg-bubble is-assistant' },
      msg.completeness && msg.completeness.level !== 'complete'
        ? renderCompletenessBanner(msg.completeness, { onFixGap, onApplyOverlapRange, compact: true })
        : null,
      renderMarkdownBlocks(msg.answer_md || msg.text || ''),
      violations.length > 0
        ? el(
            'div',
            { className: 'ana-violation-note' },
            `已自动校验并拦截 ${violations.length} 处未核验输出（${violations.slice(0, 3).join('、')}）。`,
          )
        : null,
      citations.length > 0
        ? el(
            'div',
            { className: 'ana-cite-box' },
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm',
                onClick: () => onToggleCitations(idx),
              },
              citeOpen ? `收起指标溯源（${citations.length} 项）` : `查看指标溯源（${citations.length} 项）`,
            ),
            citeOpen
              ? el(
                  'div',
                  { className: 'ana-cite-list' },
                  ...citations.map((c) =>
                    el(
                      'div',
                      { className: 'ana-cite-row' },
                      el('span', { className: 'ana-cite-val' }, c.formatted),
                      el('span', { className: 'ana-cite-label' }, c.label || c.id),
                      el('code', { className: 'dash-mono dash-muted' }, c.id),
                      c.description ? el('span', { className: 'dash-muted' }, `· ${c.description}`) : null,
                    ),
                  ),
                )
              : null,
          )
        : null,
    ),
  );
}

export function renderAnalyticsChatPanel({
  analyticsState,
  shops = [],
  anchorToday = '',
  onFilterChange = () => {},
  onSceneChange = () => {},
  onMarginRateChange = null,
  onQuickDatePreset = null,
  onApplyOverlapRange = null,
  onDraftChange = () => {},
  onSend = () => {},
  onQuickPrompt = () => {},
  onResetConversation = () => {},
  onToggleCitations = () => {},
  onFixGap = () => {},
  onOpenProfitPage = () => {},
  onOpenAiSettings = () => {},
} = {}) {
  const st = analyticsState || createAnalyticsChatState();
  const shopList = Array.isArray(shops) ? shops : [];
  const rawMargin = st.completeness?.default_gross_margin_rate ?? st.defaultGrossMarginRate ?? 0.4;
  const marginPct = Math.round(Number(rawMargin) * 1000) / 10;
  const effectiveStart = st.startDate || st.completeness?.range_start || '';
  const effectiveEnd = st.endDate || st.completeness?.range_end || '';
  const activePreset = detectActiveDatePreset(effectiveStart, effectiveEnd, anchorToday);
  const isCustomStart = Boolean(effectiveStart && activePreset === null);
  const isCustomEnd = Boolean(effectiveEnd && activePreset === null);

  const shopSelect = el(
    'select',
    {
      className: 'dash-select',
      'aria-label': '分析店铺',
      onChange: (e) => onFilterChange({ shopKey: e.target.value }),
    },
    shopList.length === 0 ? el('option', { value: '' }, '暂无店铺数据（请先采集/导入）') : null,
    ...shopList.map((s) =>
      el(
        'option',
        { value: s.shop_key, selected: s.shop_key === st.shopKey },
        `${s.platform === 'tb' ? '[淘宝] ' : '[拼多多] '}${s.shop_name || s.shop_id || s.shop_key}`,
      ),
    ),
  );

  const sendBtn = el(
    'button',
    {
      type: 'button',
      className: 'dash-btn dash-btn-primary',
      disabled: Boolean(st.sending || !st.shopKey || !String(st.draft || '').trim()),
      onClick: () => onSend(),
    },
    st.sending ? '分析中…' : '发送分析',
  );

  return el(
    'div',
    { className: 'ana-shell' },
    // 顶部筛选栏
    el(
      'div',
      { className: 'dash-card ana-toolbar' },
      el(
        'div',
        { className: 'ana-toolbar-row' },
        shopSelect,
        el('input', {
          type: 'date',
          className: `dash-input ana-date-input${isCustomStart ? ' is-active' : ''}`,
          'aria-label': '开始日期',
          value: effectiveStart,
          onChange: (e) => onFilterChange({ startDate: e.target.value }),
        }),
        el('span', { className: 'dash-muted' }, '至'),
        el('input', {
          type: 'date',
          className: `dash-input ana-date-input${isCustomEnd ? ' is-active' : ''}`,
          'aria-label': '结束日期',
          value: effectiveEnd,
          onChange: (e) => onFilterChange({ endDate: e.target.value }),
        }),
        onQuickDatePreset
          ? el(
              'div',
              { className: 'ana-preset-group' },
              ...QUICK_DATE_PRESETS.map((d) => {
                const isActive = activePreset === d;
                return el(
                  'button',
                  {
                    type: 'button',
                    className: `ana-preset-btn${isActive ? ' is-active' : ''}`,
                    'aria-pressed': isActive ? 'true' : 'false',
                    disabled: Boolean(!st.shopKey),
                    onClick: () => onQuickDatePreset(d),
                  },
                  `近${d}天`,
                );
              }),
            )
          : null,
        onMarginRateChange
          ? el(
              'label',
              { className: 'ana-margin-control', title: '未单独配置 SKU 成本时，按此默认毛利率估算毛利与净利，修改后立即重算' },
              el('span', { className: 'ana-control-label' }, '默认毛利'),
              el('input', {
                type: 'number',
                min: '0',
                max: '100',
                step: '1',
                className: 'dash-input ana-margin-input',
                'aria-label': '默认毛利率百分比',
                disabled: Boolean(!st.shopKey || st.marginSaving),
                value: String(marginPct),
                onChange: (e) => {
                  const raw = String(e.target?.value ?? '').trim();
                  if (!raw) return;
                  const val = Number(raw);
                  if (Number.isFinite(val) && val >= 0 && val <= 100) {
                    onMarginRateChange(val);
                  }
                },
              }),
              el('span', { className: 'ana-control-label' }, st.marginSaving ? '保存中…' : '%'),
            )
          : null,
        el(
          'button',
          { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => onResetConversation() },
          '新建会话',
        ),
        el(
          'button',
          { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => onOpenProfitPage() },
          '📊 利润明细表',
        ),
        el(
          'button',
          { type: 'button', className: 'dash-btn dash-btn-sm', onClick: () => onOpenAiSettings() },
          '⚙ Dify / 模型设置',
        ),
      ),
      el(
        'div',
        { className: 'ana-scene-row' },
        ...ANALYTICS_SCENES.map((sc) =>
          el(
            'button',
            {
              type: 'button',
              className: `dash-btn dash-btn-sm ${st.scene === sc.key ? 'dash-btn-primary' : ''}`,
              onClick: () => onSceneChange(sc.key),
            },
            sc.label,
          ),
        ),
      ),
    ),
    // 完整性状态横幅（始终可见）
    st.completenessError
      ? el('div', { className: 'dash-notice err' }, st.completenessError)
      : renderCompletenessBanner(st.completeness, { onFixGap, onApplyOverlapRange }),
    // 快捷提问
    el(
      'div',
      { className: 'ana-quick-row' },
      el('span', { className: 'dash-muted' }, '一键分析：'),
      ...ANALYTICS_QUICK_PROMPTS.map((qp) =>
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm',
            disabled: Boolean(st.sending || !st.shopKey),
            onClick: () => onQuickPrompt(qp),
          },
          qp.label,
        ),
      ),
    ),
    // 消息列表
    el(
      'div',
      { className: 'ana-thread' },
      st.messages.length === 0
        ? el(
            'div',
            { className: 'dash-card ana-empty' },
            el('div', { className: 'ana-empty-title' }, '📊 AI 店铺经营分析已就绪'),
            el(
              'div',
              { className: 'dash-muted' },
              '所有业务数字严格由代码计算并通过指标占位符核验；数据有缺口时顶部强制明示；支持追问具体单品、日期（如“上周”“近30天”“11月”）及退货/推广归因。',
            ),
          )
        : null,
      ...st.messages.map((m, i) =>
        renderMessageCard(m, i, {
          expandedCitations: st.expandedCitations,
          onToggleCitations,
          onFixGap,
          onApplyOverlapRange,
        }),
      ),
      st.sending ? el('div', { className: 'ana-loading' }, '正在计算事实包并生成经营分析…') : null,
      st.error ? el('div', { className: 'dash-notice err' }, st.error) : null,
    ),
    // 输入区
    el(
      'div',
      { className: 'ana-composer' },
      el('textarea', {
        className: 'dash-input ana-textarea',
        rows: '2',
        placeholder: st.shopKey
          ? '输入经营问题（如：总结近30天利润和退货率 / 为什么车前包亏钱 / 上周全站费比变化）…'
          : '请先选择店铺或导入订单与推广数据…',
        value: st.draft || '',
        disabled: Boolean(st.sending || !st.shopKey),
        onInput: (e) => {
          const val = e.target.value;
          onDraftChange(val);
          sendBtn.disabled = Boolean(st.sending || !st.shopKey || !String(val || '').trim());
        },
        onKeydown: (e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            if (!st.sending && st.shopKey && String(e.target?.value ?? st.draft ?? '').trim()) {
              onSend();
            }
          }
        },
      }),
      sendBtn,
    ),
  );
}
