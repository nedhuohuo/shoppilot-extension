/**
 * AI 变更显著视觉对比确认卡片组件（CRITICAL 安全与人机确认界面）
 *
 * 视觉区分契约：
 * - 🟢 ADD (`+ 新增`): 粗翠绿左边框 + 绿底高对比卡片 + 规范校验通过标 + 勾选框
 * - 🔵 REPLACE (`⇄ 替换`): 粗靛蓝左边框 + 显式双栏视觉 Diff（原内容删除线灰底 → 替换后新内容高亮；支持图文对比）+ 勾选框
 * - 🔴 EXCLUDE (`− 排除`): 粗红左边框 + 排除理由 + 「原件保留不删」安心标签 + 勾选框
 * - 🟠 NEEDS_HUMAN (`! 人工必填`): 琥珀警示卡，无勾选框，提示人工补填
 * - ⛔ RULE_BLOCKED (`⛔ 规则拦截`): 深红拦截卡，无勾选框，强制禁止采纳
 *
 * 严禁使用 innerHTML；所有 DOM 均通过 dom_primitives.js 的 el() 构建。
 */

import { clearNode, el, replaceChildrenStable } from '../../shared/dom_primitives.js';
import { svgIcon } from '../../shared/icons.js';

export const CARD_KINDS = Object.freeze({
  ADD: 'ADD',
  REPLACE: 'REPLACE',
  EXCLUDE: 'EXCLUDE',
  NEEDS_HUMAN: 'NEEDS_HUMAN',
  RULE_BLOCKED: 'RULE_BLOCKED',
});

const SELECTABLE_KINDS = new Set([
  CARD_KINDS.ADD,
  CARD_KINDS.REPLACE,
  CARD_KINDS.EXCLUDE,
]);

const CARD_VISUAL_META = Object.freeze({
  [CARD_KINDS.ADD]: Object.freeze({
    kind: CARD_KINDS.ADD,
    pillText: '+ 新增',
    label: '新增内容',
    accentClass: 'ai-card-add',
    pillClass: 'ai-pill-add',
    selectable: true,
    defaultTag: '✓ 规范校验通过',
    checkboxLabel: '采纳此新增',
  }),
  [CARD_KINDS.REPLACE]: Object.freeze({
    kind: CARD_KINDS.REPLACE,
    pillText: '⇄ 替换',
    label: '替换内容',
    accentClass: 'ai-card-replace',
    pillClass: 'ai-pill-replace',
    selectable: true,
    defaultTag: '✓ 规范校验通过',
    checkboxLabel: '采纳此替换',
  }),
  [CARD_KINDS.EXCLUDE]: Object.freeze({
    kind: CARD_KINDS.EXCLUDE,
    pillText: '− 排除',
    label: '排除素材',
    accentClass: 'ai-card-exclude',
    pillClass: 'ai-pill-exclude',
    selectable: true,
    defaultTag: '原件保留不删',
    checkboxLabel: '采纳此排除',
  }),
  [CARD_KINDS.NEEDS_HUMAN]: Object.freeze({
    kind: CARD_KINDS.NEEDS_HUMAN,
    pillText: '! 人工必填',
    label: '人工必填缺项',
    accentClass: 'ai-card-human',
    pillClass: 'ai-pill-human',
    selectable: false,
    defaultTag: '需人工补填，不自动写入',
    checkboxLabel: '',
  }),
  [CARD_KINDS.RULE_BLOCKED]: Object.freeze({
    kind: CARD_KINDS.RULE_BLOCKED,
    pillText: '⛔ 规则拦截',
    label: '硬规范拦截',
    accentClass: 'ai-card-blocked',
    pillClass: 'ai-pill-blocked',
    selectable: false,
    defaultTag: '已硬拦截，禁止采纳',
    checkboxLabel: '',
  }),
});

export function getCardId(card, fallbackIndex = 0) {
  return String(card?.card_id || card?.id || `card_${fallbackIndex}`);
}

/**
 * 确定性卡片分类：凡硬校验未通过或标记拦截者，一律强制归为 RULE_BLOCKED（fail-closed）。
 */
export function classifyDiffCard(card) {
  if (!card || typeof card !== 'object') return CARD_KINDS.RULE_BLOCKED;
  const rawOp = String(card.op || card.kind || card.action || '').trim().toUpperCase();
  const validationStatus = String(
    card.validator_status || card.validation_status || card.status || '',
  ).trim().toUpperCase();

  if (
    rawOp === CARD_KINDS.RULE_BLOCKED ||
    card.rule_blocked === true ||
    card.hard_blocked === true ||
    validationStatus === 'RULE_BLOCKED' ||
    validationStatus === 'BLOCKED' ||
    card.rule_check?.passed === false ||
    card.validation?.passed === false ||
    (card.selectable === false && rawOp !== CARD_KINDS.NEEDS_HUMAN && validationStatus !== 'NEEDS_HUMAN')
  ) {
    return CARD_KINDS.RULE_BLOCKED;
  }

  if (rawOp === CARD_KINDS.NEEDS_HUMAN || validationStatus === 'NEEDS_HUMAN') {
    return CARD_KINDS.NEEDS_HUMAN;
  }
  if (rawOp === CARD_KINDS.ADD) return CARD_KINDS.ADD;
  if (rawOp === CARD_KINDS.REPLACE) return CARD_KINDS.REPLACE;
  if (rawOp === CARD_KINDS.EXCLUDE) return CARD_KINDS.EXCLUDE;

  return CARD_KINDS.RULE_BLOCKED;
}

export function isCardSelectable(card) {
  return SELECTABLE_KINDS.has(classifyDiffCard(card));
}

export function getCardVisualMeta(kindOrCard) {
  const kind =
    typeof kindOrCard === 'string' && CARD_VISUAL_META[kindOrCard]
      ? kindOrCard
      : classifyDiffCard(kindOrCard);
  return CARD_VISUAL_META[kind] || CARD_VISUAL_META[CARD_KINDS.RULE_BLOCKED];
}

/**
 * 卡片勾选确认状态机（纯逻辑，支持独立单测）：
 * - 强约束：RULE_BLOCKED 与 NEEDS_HUMAN 永远不可被勾选或包含于 confirmed_card_ids 中。
 */
export function createDiffSelectionState(cards = [], { preselectSelectable = true } = {}) {
  const normalized = (Array.isArray(cards) ? cards : []).map((card, idx) => {
    const id = getCardId(card, idx);
    const kind = classifyDiffCard(card);
    const selectable = SELECTABLE_KINDS.has(kind);
    return { id, kind, selectable, card };
  });

  const byId = new Map(normalized.map((item) => [item.id, item]));
  const selected = new Set();

  if (preselectSelectable) {
    for (const item of normalized) {
      if (item.selectable) selected.add(item.id);
    }
  }

  function toggle(cardId, explicitChecked) {
    const entry = byId.get(String(cardId));
    if (!entry || !entry.selectable) {
      return false;
    }
    const next =
      typeof explicitChecked === 'boolean' ? explicitChecked : !selected.has(entry.id);
    if (next) {
      selected.add(entry.id);
    } else {
      selected.delete(entry.id);
    }
    return selected.has(entry.id);
  }

  function selectAll() {
    for (const item of normalized) {
      if (item.selectable) selected.add(item.id);
    }
  }

  function clearAll() {
    selected.clear();
  }

  function isSelected(cardId) {
    return selected.has(String(cardId));
  }

  function getSelectedIds() {
    return normalized
      .filter((item) => item.selectable && selected.has(item.id))
      .map((item) => item.id);
  }

  function getSummary() {
    let selectableCount = 0;
    let selectedCount = 0;
    let addCount = 0;
    let replaceCount = 0;
    let excludeCount = 0;
    let humanCount = 0;
    let blockedCount = 0;

    for (const item of normalized) {
      if (item.kind === CARD_KINDS.NEEDS_HUMAN) humanCount += 1;
      else if (item.kind === CARD_KINDS.RULE_BLOCKED) blockedCount += 1;

      if (item.selectable) {
        selectableCount += 1;
        if (selected.has(item.id)) {
          selectedCount += 1;
          if (item.kind === CARD_KINDS.ADD) addCount += 1;
          else if (item.kind === CARD_KINDS.REPLACE) replaceCount += 1;
          else if (item.kind === CARD_KINDS.EXCLUDE) excludeCount += 1;
        }
      }
    }

    const summaryText = `已勾选 ${selectedCount}/${selectableCount} 项变更（新增 ${addCount} · 替换 ${replaceCount} · 排除 ${excludeCount}）`;
    return {
      totalCount: normalized.length,
      selectableCount,
      selectedCount,
      addCount,
      replaceCount,
      excludeCount,
      humanCount,
      blockedCount,
      summaryText,
    };
  }

  function buildConfirmPayload(proposalId) {
    return {
      proposal_id: String(proposalId || ''),
      confirmed_card_ids: getSelectedIds(),
    };
  }

  return {
    items: normalized,
    toggle,
    selectAll,
    clearAll,
    isSelected,
    getSelectedIds,
    getSummary,
    buildConfirmPayload,
  };
}

function formatDisplayValue(value) {
  if (value === undefined || value === null || value === '') return '（空）';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value
      .map((v) => (typeof v === 'object' && v !== null ? v.filename || v.label || v.name || JSON.stringify(v) : String(v)))
      .join(' / ');
  }
  if (typeof value === 'object') {
    if (value.text) return String(value.text);
    if (value.title) return String(value.title);
    if (value.filename) {
      const dims = value.width && value.height ? ` (${value.width}×${value.height})` : '';
      return `${value.filename}${dims}`;
    }
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function extractMediaSpec(candidate, explicitMedia, resolveMediaUrl) {
  const srcObj = explicitMedia || (candidate && typeof candidate === 'object' ? candidate : null);
  const rawUrl =
    srcObj?.thumbnail_url ||
    srcObj?.image_url ||
    srcObj?.preview_url ||
    srcObj?.url ||
    (typeof candidate === 'string' && /^https?:\/\/.+\.(?:jpg|jpeg|png|webp|gif)(?:\?.*)?$/i.test(candidate)
      ? candidate
      : '');
  const sha = srcObj?.sha256 || '';
  const resolvedUrl = rawUrl || (sha && typeof resolveMediaUrl === 'function' ? resolveMediaUrl(sha) : '');
  if (!resolvedUrl && !srcObj?.filename) return null;

  const dims =
    srcObj?.width && srcObj?.height ? `${srcObj.width}×${srcObj.height}` : '';
  return {
    url: resolvedUrl,
    filename: srcObj?.filename || srcObj?.label || '',
    dims,
  };
}

function renderMediaPreview(spec, altText) {
  if (!spec) return null;
  return el(
    'div',
    { className: 'ai-media-preview' },
    spec.url
      ? el('img', {
          src: spec.url,
          alt: altText,
          className: 'ai-media-thumb',
          loading: 'lazy',
        })
      : el('div', { className: 'ai-media-placeholder' }, '素材预览'),
    el(
      'div',
      { className: 'ai-media-meta' },
      spec.filename ? el('div', { className: 'ai-mono' }, spec.filename) : null,
      spec.dims ? el('span', { className: 'ai-dim-tag' }, spec.dims) : null,
    ),
  );
}

function renderCardBody(card, kind, resolveMediaUrl) {
  const beforeVal =
    card.before_value ?? card.before ?? card.old_value ?? card.original_value ?? card.previous;
  const afterVal =
    card.after_value ?? card.after ?? card.new_value ?? card.proposed_value ?? card.value;
  const rationale = card.rationale || card.reason || card.explanation || '';
  const blockReason =
    card.validator_message ||
    card.block_reason ||
    card.validation_reason ||
    card.rule_check?.reason ||
    card.validation?.reason ||
    '';

  if (kind === CARD_KINDS.ADD) {
    const afterMedia = extractMediaSpec(afterVal, card.after_media || card.after_meta || card.media, resolveMediaUrl);
    return el(
      'div',
      { className: 'ai-card-body' },
      el(
        'div',
        { className: 'ai-add-box' },
        el('div', { className: 'ai-box-label' }, '新增内容'),
        afterMedia ? renderMediaPreview(afterMedia, '新增素材') : null,
        el('div', { className: 'ai-add-value' }, formatDisplayValue(afterVal)),
      ),
      rationale ? el('div', { className: 'ai-rationale' }, `依据：${rationale}`) : null,
    );
  }

  if (kind === CARD_KINDS.REPLACE) {
    const beforeMedia = extractMediaSpec(beforeVal, card.before_media || card.before_meta, resolveMediaUrl);
    const afterMedia = extractMediaSpec(afterVal, card.after_media || card.after_meta, resolveMediaUrl);
    return el(
      'div',
      { className: 'ai-card-body' },
      el(
        'div',
        { className: 'ai-diff-panels' },
        el(
          'div',
          { className: 'ai-diff-panel ai-diff-before' },
          el('div', { className: 'ai-box-label' }, '原内容'),
          beforeMedia ? renderMediaPreview(beforeMedia, '原素材') : null,
          el('div', { className: 'ai-diff-before-text' }, formatDisplayValue(beforeVal)),
        ),
        el('div', { className: 'ai-diff-arrow', 'aria-hidden': 'true' }, '→'),
        el(
          'div',
          { className: 'ai-diff-panel ai-diff-after' },
          el('div', { className: 'ai-box-label' }, '替换后新内容'),
          afterMedia ? renderMediaPreview(afterMedia, '替换后素材') : null,
          el('div', { className: 'ai-diff-after-text' }, formatDisplayValue(afterVal)),
        ),
      ),
      rationale ? el('div', { className: 'ai-rationale' }, `替换理由：${rationale}`) : null,
    );
  }

  if (kind === CARD_KINDS.EXCLUDE) {
    const targetMedia = extractMediaSpec(
      beforeVal ?? afterVal,
      card.media || card.before_media || card.before_meta,
      resolveMediaUrl,
    );
    return el(
      'div',
      { className: 'ai-card-body' },
      el(
        'div',
        { className: 'ai-exclude-box' },
        targetMedia ? renderMediaPreview(targetMedia, '待排除素材') : null,
        el(
          'div',
          { className: 'ai-exclude-info' },
          el('div', { className: 'ai-exclude-target' }, formatDisplayValue(beforeVal ?? afterVal ?? card.target_path)),
          el(
            'div',
            { className: 'ai-rationale' },
            `排除原因：${rationale || '不符合当前平台规范'}`,
          ),
        ),
      ),
    );
  }

  if (kind === CARD_KINDS.NEEDS_HUMAN) {
    return el(
      'div',
      { className: 'ai-card-body' },
      el(
        'div',
        { className: 'ai-human-box' },
        el('div', { className: 'ai-box-label' }, '需人工处理说明'),
        el('div', null, rationale || formatDisplayValue(afterVal || beforeVal) || '该项涉及核心业务事实，须由人工手工填写'),
      ),
    );
  }

  // RULE_BLOCKED
  return el(
    'div',
    { className: 'ai-card-body' },
    el(
      'div',
      { className: 'ai-blocked-box' },
      el('div', { className: 'ai-box-label' }, '确定性硬规范拦截原因'),
      el(
        'div',
        { className: 'ai-blocked-reason' },
        blockReason || rationale || '该 AI 提案违反平台发包硬规范（如越权改价/改编码/尺寸不达标/角色混放），已被系统强制拦截。',
      ),
    ),
  );
}

const IMAGE_REVIEW_SCOPES = new Set([
  'main_images',
  'main',
  'detail_images',
  'detail',
  'sku_images',
  'sku',
  'assets',
]);
const IMAGE_REVIEW_TEXT_RE =
  /(顺序|排序|首图|visual_review|复核.*(?:主图|详情图|sku\s*图|图片|画面|素材)|(?:主图|详情图|sku\s*图|图片|画面|素材).*复核|元数据无法(?:确认|判断)|仅含文件元数据|逐张查看)/i;
const IMAGE_HARD_DEFECT_RE = /(<\s*800|不足\s*800|低于\s*800|小于\s*800|缺失主图|无主图|0\s*张主图)/i;

const PRICE_SKU_SCOPES = new Set([
  'pricing',
  'price',
  'sku',
  'skus',
  'inventory',
  'stock',
  'merchant_code',
]);
const PRICE_SKU_TEXT_RE = /(价格|售价|拼团价|拼单价|单买价|库存|商家编码|merchant_code|sku_price)/i;
const MERCHANT_CODE_RE = /^[A-Za-z0-9._-]{2,64}$/;

export function isImageReviewNoticeCard(card, kind = classifyDiffCard(card)) {
  if (kind !== CARD_KINDS.NEEDS_HUMAN || !card || typeof card !== 'object') return false;
  const scope = String(card.target_scope || '').trim().toLowerCase();
  const combined = `${card.target_key || ''} ${card.title || ''} ${card.rationale || ''}`;
  if (IMAGE_HARD_DEFECT_RE.test(combined)) return false;
  if (IMAGE_REVIEW_SCOPES.has(scope) && IMAGE_REVIEW_TEXT_RE.test(combined)) return true;
  return /复核.*(?:主图|详情图|sku\s*图|图片|画面)|元数据无法(?:确认|判断).*(?:水印|买家秀|拼接)/i.test(
    combined,
  );
}

export function isPriceSkuReviewCard(card, kind = classifyDiffCard(card)) {
  if (kind !== CARD_KINDS.NEEDS_HUMAN || !card || typeof card !== 'object') return false;
  if (isImageReviewNoticeCard(card, kind)) return false;
  const scope = String(card.target_scope || '').trim().toLowerCase();
  const combined = `${card.target_key || ''} ${card.title || ''} ${card.rationale || ''}`;
  return PRICE_SKU_SCOPES.has(scope) || PRICE_SKU_TEXT_RE.test(combined);
}

function buildSkuReviewRows(product, draft) {
  const coreSkus = Array.isArray(product?.skus) ? product.skus : [];
  const allAssets = Array.isArray(product?.assets) ? product.assets : [];
  const useSkuSpecs = new Set();
  const excludedSkuSpecs = new Set();
  for (const a of allAssets) {
    if (!a || a.role !== 'sku') continue;
    const sp = String(a.sku_spec || a.spec || '').trim();
    if (!sp) continue;
    if (a.disposition === 'exclude') excludedSkuSpecs.add(sp);
    else useSkuSpecs.add(sp);
  }
  for (const sp of useSkuSpecs) excludedSkuSpecs.delete(sp);

  const draftSkus = Array.isArray(draft?.skus) ? draft.skus : [];
  const draftPrices = draft?.sku_prices && typeof draft.sku_prices === 'object' ? draft.sku_prices : {};
  const draftCodes =
    draft?.sku_merchant_codes && typeof draft.sku_merchant_codes === 'object'
      ? draft.sku_merchant_codes
      : {};
  const draftStocks = draft?.sku_stocks && typeof draft.sku_stocks === 'object' ? draft.sku_stocks : {};

  const draftByKey = new Map();
  for (const item of draftSkus) {
    if (!item || typeof item !== 'object') continue;
    if (item.sku_id) draftByKey.set(String(item.sku_id), item);
    if (item.spec) draftByKey.set(String(item.spec), item);
  }

  return coreSkus
    .filter((s) => {
      if (!s || typeof s !== 'object' || s.enabled === false) return false;
      const sp = String(s.spec || s.spec_label || '').trim();
      return !(sp && excludedSkuSpecs.has(sp));
    })
    .map((s, idx) => {
      const skuId = String(s.sku_id || `sku_${idx + 1}`);
      const spec = String(s.spec || s.spec_label || `规格 ${idx + 1}`);
      const dEntry = draftByKey.get(skuId) || draftByKey.get(spec) || {};
      const origCurrentPrice =
        s.source_current_price ?? s.current_price ?? s.price ?? '';
      const origOriginalPrice = s.source_original_price ?? s.original_price ?? '';
      const origStock = s.stock ?? '';
      const origMerchantCode = String(s.merchant_code || '').trim();

      const currentCode = String(
        dEntry.merchant_code ?? draftCodes[skuId] ?? origMerchantCode ?? '',
      ).trim();
      const rawPrice =
        dEntry.price ?? draftPrices[skuId] ?? draftPrices[spec] ?? '';
      const rawSinglePrice = dEntry.single_price ?? '';
      const rawStock = dEntry.stock ?? draftStocks[skuId] ?? '';

      return {
        sku_id: skuId,
        spec,
        origCurrentPrice: origCurrentPrice === null || origCurrentPrice === undefined ? '' : String(origCurrentPrice),
        origOriginalPrice: origOriginalPrice === null || origOriginalPrice === undefined ? '' : String(origOriginalPrice),
        origStock: origStock === null || origStock === undefined ? '' : String(origStock),
        origMerchantCode,
        merchant_code: currentCode,
        price: rawPrice === null || rawPrice === undefined ? '' : String(rawPrice),
        single_price: rawSinglePrice === null || rawSinglePrice === undefined ? '' : String(rawSinglePrice),
        stock: rawStock === null || rawStock === undefined ? '' : String(rawStock),
      };
    });
}

function evaluateSkuRowState(row) {
  const missing = [];
  const code = String(row.merchant_code || '').trim();
  if (!code) missing.push('商家编码');
  else if (!MERCHANT_CODE_RE.test(code)) missing.push('编码格式');

  const priceNum = Number(row.price);
  if (String(row.price || '').trim() === '' || !Number.isFinite(priceNum) || priceNum <= 0) {
    missing.push('售价');
  }

  const stockRaw = String(row.stock ?? '').trim();
  if (stockRaw === '' || !Number.isInteger(Number(stockRaw)) || Number(stockRaw) < 0) {
    missing.push('库存');
  }

  return {
    ok: missing.length === 0,
    missing,
    codeValid: Boolean(code) && MERCHANT_CODE_RE.test(code),
  };
}

function createSkuPriceReviewPanel({ product, draft, platform, card, onSaveSkuReview }) {
  const isPdd = String(platform || '').toLowerCase() === 'pdd';
  const rows = buildSkuReviewRows(product, draft);
  if (rows.length === 0) {
    return el(
      'div',
      { className: 'ai-card-body' },
      el(
        'div',
        { className: 'ai-human-box' },
        el('div', { className: 'ai-box-label' }, '需人工处理说明'),
        el('div', null, card.rationale || '当前商品暂无 SKU 记录，请先在核心资料中补充 SKU。'),
      ),
    );
  }

  let saving = false;
  let dirty = false;
  let savedAtText = '';
  let errorText = '';

  const statusTextEl = el('span', { className: 'ai-sku-review-status' }, '核对无误或修改后，请手动点击右侧确认保存');
  const saveBtnEl = el(
    'button',
    {
      type: 'button',
      className: 'dash-btn dash-btn-primary dash-btn-sm ai-sku-confirm-btn',
      onClick: () => void handleConfirmSave(),
    },
    '手动确认并保存核对',
  );

  function syncFooterStatus() {
    saveBtnEl.disabled = saving;
    saveBtnEl.className = `dash-btn dash-btn-sm ai-sku-confirm-btn ${dirty ? 'dash-btn-save-dirty' : 'dash-btn-primary'}`;
    saveBtnEl.textContent = saving ? '正在保存核对...' : '手动确认并保存核对';
    if (errorText) {
      statusTextEl.className = 'ai-sku-review-status is-err';
      statusTextEl.textContent = errorText;
    } else if (dirty) {
      statusTextEl.className = 'ai-sku-review-status is-dirty';
      statusTextEl.textContent = '● 已修改当前资料，请点击右侧「手动确认并保存核对」落库';
    } else if (savedAtText) {
      statusTextEl.className = 'ai-sku-review-status is-ok';
      statusTextEl.textContent = `✓ 已人工确认并保存（${savedAtText}）`;
    } else {
      statusTextEl.className = 'ai-sku-review-status';
      statusTextEl.textContent = '核对「原始资料」与「当前资料」，修改后点击右侧手动确认保存';
    }
  }

  const rowUpdaters = [];

  async function handleConfirmSave() {
    if (saving) return;
    errorText = '';
    for (const r of rows) {
      const code = String(r.merchant_code || '').trim();
      if (code && !MERCHANT_CODE_RE.test(code)) {
        errorText = `规格「${r.spec}」商家编码格式不规范（仅支持 2~64 位字母/数字/._-）`;
        syncFooterStatus();
        return;
      }
      const pRaw = String(r.price || '').trim();
      if (pRaw && (!Number.isFinite(Number(pRaw)) || Number(pRaw) <= 0)) {
        errorText = `规格「${r.spec}」售价必须为大于 0 的数字`;
        syncFooterStatus();
        return;
      }
      const spRaw = String(r.single_price || '').trim();
      if (spRaw && (!Number.isFinite(Number(spRaw)) || Number(spRaw) <= 0)) {
        errorText = `规格「${r.spec}」单买价必须为大于 0 的数字`;
        syncFooterStatus();
        return;
      }
      const stRaw = String(r.stock ?? '').trim();
      if (stRaw && (!Number.isInteger(Number(stRaw)) || Number(stRaw) < 0)) {
        errorText = `规格「${r.spec}」库存必须为非负整数`;
        syncFooterStatus();
        return;
      }
    }

    saving = true;
    syncFooterStatus();
    try {
      await onSaveSkuReview?.({
        platform: platform || '',
        rows: rows.map((r) => ({
          sku_id: r.sku_id,
          spec: r.spec,
          merchant_code: String(r.merchant_code || '').trim(),
          price: String(r.price || '').trim(),
          single_price: String(r.single_price || '').trim(),
          stock: String(r.stock ?? '').trim(),
        })),
      });
      for (let i = 0; i < rows.length; i += 1) {
        rows[i].origMerchantCode = String(rows[i].merchant_code || '').trim();
        rowUpdaters[i]?.();
      }
      dirty = false;
      savedAtText = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    } catch (err) {
      errorText = `保存失败：${err?.message || err}`;
    } finally {
      saving = false;
      syncFooterStatus();
    }
  }

  const tbodyRows = rows.map((row) => {
    const origCodeValEl = el('span', { className: 'ai-mono' }, '');
    const stateTagEl = el('span', { className: 'dash-tag' }, '');

    const updateRowUi = () => {
      origCodeValEl.textContent = row.origMerchantCode || '缺失';
      origCodeValEl.className = row.origMerchantCode ? 'ai-mono' : 'ai-sku-missing';
      const st = evaluateSkuRowState(row);
      stateTagEl.className = `dash-tag ${st.ok ? 'tag-ok' : 'tag-warn'}`;
      stateTagEl.textContent = st.ok ? '✓ 已齐备' : `待补：${st.missing.join('/')}`;
    };
    rowUpdaters.push(updateRowUi);
    updateRowUi();

    const origPriceParts = [];
    if (row.origCurrentPrice) origPriceParts.push(`现价 ¥${row.origCurrentPrice}`);
    if (row.origOriginalPrice && row.origOriginalPrice !== row.origCurrentPrice) {
      origPriceParts.push(`原价 ¥${row.origOriginalPrice}`);
    }

    return el(
      'tr',
      { dataset: { skuSpec: row.spec } },
      el('td', { className: 'ai-sku-spec-cell' }, row.spec),
      el(
        'td',
        { className: 'ai-sku-orig-cell' },
        el(
          'div',
          { className: 'ai-sku-orig-line' },
          el('span', { className: 'ai-sku-orig-k' }, '采集价：'),
          el('span', { className: 'ai-mono' }, origPriceParts.length ? origPriceParts.join(' / ') : '—'),
        ),
        el(
          'div',
          { className: 'ai-sku-orig-line' },
          el('span', { className: 'ai-sku-orig-k' }, '原库存：'),
          el('span', { className: 'ai-mono' }, row.origStock || '—'),
        ),
        el(
          'div',
          { className: 'ai-sku-orig-line' },
          el('span', { className: 'ai-sku-orig-k' }, '库内编码：'),
          origCodeValEl,
        ),
      ),
      el(
        'td',
        { className: 'ai-sku-edit-cell' },
        el(
          'div',
          { className: 'ai-sku-edit-grid' },
          el(
            'label',
            { className: 'ai-sku-field' },
            el('span', { className: 'ai-sku-field-label' }, '商家编码'),
            el('input', {
              type: 'text',
              className: 'dash-input dash-input-sm dash-mono',
              placeholder: '手动填写商家编码',
              value: row.merchant_code,
              dataset: { field: 'merchant_code', skuSpec: row.spec },
              onInput: (e) => {
                row.merchant_code = e.target.value;
                dirty = true;
                errorText = '';
                updateRowUi();
                syncFooterStatus();
              },
            }),
          ),
          el(
            'label',
            { className: 'ai-sku-field' },
            el('span', { className: 'ai-sku-field-label' }, isPdd ? '拼单价 (¥)' : '平台售价 (¥)'),
            el('input', {
              type: 'text',
              inputmode: 'decimal',
              className: 'dash-input dash-input-sm dash-mono',
              placeholder: '手工填写，不沿用淘宝价',
              value: row.price,
              dataset: { field: 'price', skuSpec: row.spec },
              onInput: (e) => {
                row.price = e.target.value;
                dirty = true;
                errorText = '';
                updateRowUi();
                syncFooterStatus();
              },
            }),
          ),
          isPdd
            ? el(
                'label',
                { className: 'ai-sku-field' },
                el('span', { className: 'ai-sku-field-label' }, '单买价 (¥)'),
                el('input', {
                  type: 'text',
                  inputmode: 'decimal',
                  className: 'dash-input dash-input-sm dash-mono',
                  placeholder: '可选，高于拼单价',
                  value: row.single_price,
                  dataset: { field: 'single_price', skuSpec: row.spec },
                  onInput: (e) => {
                    row.single_price = e.target.value;
                    dirty = true;
                    errorText = '';
                    syncFooterStatus();
                  },
                }),
              )
            : null,
          el(
            'label',
            { className: 'ai-sku-field ai-sku-field-stock' },
            el('span', { className: 'ai-sku-field-label' }, '平台库存'),
            el('input', {
              type: 'number',
              min: '0',
              step: '1',
              className: 'dash-input dash-input-sm dash-mono',
              placeholder: '手工填写',
              value: row.stock,
              dataset: { field: 'stock', skuSpec: row.spec },
              onInput: (e) => {
                row.stock = e.target.value;
                dirty = true;
                errorText = '';
                updateRowUi();
                syncFooterStatus();
              },
            }),
          ),
        ),
      ),
      el('td', { className: 'ai-sku-state-cell' }, stateTagEl),
    );
  });

  syncFooterStatus();

  return el(
    'div',
    { className: 'ai-card-body' },
    el(
      'div',
      { className: 'ai-sku-review-box' },
      card.rationale
        ? el('div', { className: 'ai-sku-review-note' }, card.rationale)
        : null,
      el(
        'table',
        { className: 'dash-table dash-table-compact ai-sku-review-table' },
        el(
          'thead',
          null,
          el(
            'tr',
            null,
            el('th', null, 'SKU 规格'),
            el('th', null, '原始资料（来源采集）'),
            el('th', null, '当前资料（可直接修改）'),
            el('th', null, '核对状态'),
          ),
        ),
        el('tbody', null, ...tbodyRows),
      ),
      el(
        'div',
        { className: 'ai-sku-review-actions' },
        statusTextEl,
        onSaveSkuReview ? saveBtnEl : null,
      ),
    ),
  );
}

/**
 * 渲染完整 AI 提案确认抽屉/面板（含筛选栏、显著视觉对比卡片、粘性底部汇总确认栏）。
 */
export function renderAiDiffCards({
  proposal,
  product = null,
  draft = null,
  platform = '',
  onConfirm,
  onSaveSkuReview = null,
  onClose,
  resolveMediaUrl = null,
  preselectSelectable = true,
} = {}) {
  const proposalId = proposal?.proposal_id || proposal?.id || '';
  const cards = Array.isArray(proposal?.cards)
    ? proposal.cards
    : Array.isArray(proposal?.diff_cards)
      ? proposal.diff_cards
      : [];

  const selection = createDiffSelectionState(cards, { preselectSelectable });
  const effectivePlatform = platform || proposal?.platform || '';
  const skuReviewPanelCache = new Map();
  let activeFilter = 'ALL';
  let submitting = false;
  let confirmError = '';

  const container = el('div', { className: 'ai-diff-shell' });

  function getOrCreateSkuReviewBody(id, card) {
    if (!skuReviewPanelCache.has(id)) {
      skuReviewPanelCache.set(
        id,
        createSkuPriceReviewPanel({
          product,
          draft,
          platform: effectivePlatform,
          card,
          onSaveSkuReview,
        }),
      );
    }
    return skuReviewPanelCache.get(id);
  }

  let renderedListEl = null;
  let cardUiById = new Map();
  let footerSummaryStrongEl = null;
  let footerConfirmBtnEl = null;

  function syncSelectionUi() {
    const summary = selection.getSummary();
    for (const [cardId, ui] of cardUiById.entries()) {
      const isSel = selection.isSelected(cardId);
      if (ui.checkboxEl && Boolean(ui.checkboxEl.checked) !== isSel) {
        ui.checkboxEl.checked = isSel;
      }
      if (ui.cardEl) {
        if (ui.cardEl.classList?.toggle) {
          ui.cardEl.classList.toggle('is-selected', isSel);
        } else {
          const tokens = String(ui.cardEl.className || '')
            .split(/\s+/)
            .filter((t) => t && t !== 'is-selected');
          if (isSel) tokens.push('is-selected');
          ui.cardEl.className = tokens.join(' ');
        }
      }
    }
    if (footerSummaryStrongEl) {
      footerSummaryStrongEl.textContent = summary.summaryText;
    }
    if (footerConfirmBtnEl) {
      footerConfirmBtnEl.disabled = submitting || summary.selectedCount === 0;
    }
  }

  function renderView({ resetListScroll = false } = {}) {
    const prevListScrollTop = resetListScroll ? 0 : Number(renderedListEl?.scrollTop || 0);
    const summary = selection.getSummary();

    const imageReviewItems = selection.items.filter((item) =>
      isImageReviewNoticeCard(item.card, item.kind),
    );
    const rawDisplayItems = selection.items.filter(
      (item) => !isImageReviewNoticeCard(item.card, item.kind),
    );
    // 将拆散的 SKU 商家编码 / 价格 / 库存核对卡合并为 1 张统一核对卡，避免重复表格
    const skuReviewItems = product
      ? rawDisplayItems.filter((item) => isPriceSkuReviewCard(item.card, item.kind))
      : [];
    let displayItems = rawDisplayItems;
    if (skuReviewItems.length > 1) {
      const mergedNotes = [];
      for (const it of skuReviewItems) {
        const note = String(it.card?.rationale || it.card?.title || '').trim();
        if (note && !mergedNotes.includes(note)) mergedNotes.push(note);
      }
      const unifiedItem = {
        id: 'merged_sku_price_review',
        kind: CARD_KINDS.NEEDS_HUMAN,
        selectable: false,
        card: {
          card_id: 'merged_sku_price_review',
          op: 'NEEDS_HUMAN',
          target_scope: 'pricing',
          target_key: 'sku_code_price_stock',
          title: '核对 SKU 商家编码、价格与库存',
          rationale: mergedNotes.join('；'),
          validator_status: 'NEEDS_HUMAN',
          selectable: false,
        },
      };
      const mergedList = [];
      let inserted = false;
      for (const item of rawDisplayItems) {
        if (isPriceSkuReviewCard(item.card, item.kind)) {
          if (!inserted) {
            mergedList.push(unifiedItem);
            inserted = true;
          }
          continue;
        }
        mergedList.push(item);
      }
      displayItems = mergedList;
    }
    const visibleWarningCount = displayItems.filter(
      (item) => item.kind === CARD_KINDS.NEEDS_HUMAN || item.kind === CARD_KINDS.RULE_BLOCKED,
    ).length;

    const filterDefs = [
      { key: 'ALL', content: [`全部 (${displayItems.length})`] },
      { key: CARD_KINDS.ADD, content: [el('span', { className: 'sp-status-dot is-ok', 'aria-hidden': 'true' }), ' 新增'] },
      { key: CARD_KINDS.REPLACE, content: [el('span', { className: 'sp-status-dot is-primary', 'aria-hidden': 'true' }), ' 替换'] },
      { key: CARD_KINDS.EXCLUDE, content: [el('span', { className: 'sp-status-dot is-err', 'aria-hidden': 'true' }), ' 排除'] },
      { key: 'WARNINGS', content: [svgIcon('alert', { size: 13 }), ` 人工/拦截 (${visibleWarningCount})`] },
    ];

    const filteredItems = displayItems.filter((item) => {
      if (activeFilter === 'ALL') return true;
      if (activeFilter === 'WARNINGS') {
        return item.kind === CARD_KINDS.NEEDS_HUMAN || item.kind === CARD_KINDS.RULE_BLOCKED;
      }
      return item.kind === activeFilter;
    });

    const headerEl = el(
      'div',
      { className: 'ai-diff-header' },
      el(
        'div',
        null,
        el(
          'div',
          { className: 'ai-diff-title' },
          svgIcon('sparkles', { size: 15 }),
          ' AI 规范整理提案确认',
          proposal?.platform
            ? el('span', { className: 'ai-plat-tag' }, String(proposal.platform).toUpperCase())
            : null,
        ),
        el(
          'div',
          { className: 'ai-diff-sub' },
          `技能：${proposal?.skill_name || proposal?.skill_id || '资料包规范整理'}${proposal?.model ? ` · 模型：${proposal.model}` : ''} · 所有变更须由您显式勾选确认后方才生效`,
        ),
      ),
      onClose
        ? el(
            'button',
            {
              type: 'button',
              className: 'dash-btn',
              onClick: () => onClose(),
            },
            '关闭',
          )
        : null,
    );

    const toolbarEl = el(
      'div',
      { className: 'ai-diff-toolbar' },
      el(
        'div',
        { className: 'ai-filter-group' },
        ...filterDefs.map((f) =>
          el(
            'button',
            {
              type: 'button',
              className: `ai-filter-pill ${activeFilter === f.key ? 'is-active' : ''}`,
              onClick: () => {
                activeFilter = f.key;
                renderView({ resetListScroll: true });
              },
            },
            ...f.content,
          ),
        ),
      ),
      el(
        'div',
        { className: 'ai-bulk-actions' },
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm',
            onClick: () => {
              selection.selectAll();
              syncSelectionUi();
            },
          },
          '全选可采纳项',
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm',
            onClick: () => {
              selection.clearAll();
              syncSelectionUi();
            },
          },
          '清空勾选',
        ),
      ),
    );

    const nextCardUiById = new Map();
    const listEl = el(
      'div',
      { className: 'ai-card-list' },
      filteredItems.length === 0
        ? el('div', { className: 'ai-empty' }, '当前筛选条件下没有变更卡片。')
        : filteredItems.map(({ id, kind, selectable, card }) => {
            const meta = getCardVisualMeta(kind);
            const checked = selection.isSelected(id);
            const cardTitle = card.title || card.label || card.target_path || card.field || id;
            const targetPath = card.target_path || card.field || '';

            const isSkuReview = Boolean(product && isPriceSkuReviewCard(card, kind));

            let checkboxEl = null;
            const controlEl = selectable
              ? (() => {
                  checkboxEl = el('input', {
                    type: 'checkbox',
                    checked,
                    dataset: { cardId: id, cardKind: kind },
                    onChange: (e) => {
                      selection.toggle(id, Boolean(e.target.checked));
                      syncSelectionUi();
                    },
                  });
                  return el(
                    'label',
                    { className: 'ai-card-check' },
                    checkboxEl,
                    el('span', null, meta.checkboxLabel),
                  );
                })()
              : el(
                  'span',
                  { className: 'ai-card-locked-tag' },
                  kind === CARD_KINDS.RULE_BLOCKED
                    ? '禁止采纳'
                    : isSkuReview
                      ? '手动核对确认'
                      : '仅人工补填',
                );

            const cardEl = el(
              'article',
              {
                className: `ai-diff-card ${meta.accentClass} ${checked ? 'is-selected' : ''}`,
                dataset: { cardId: id, cardKind: kind },
              },
              el(
                'div',
                { className: 'ai-card-head' },
                el(
                  'div',
                  { className: 'ai-card-head-left' },
                  kind === CARD_KINDS.RULE_BLOCKED
                    ? el('span', { className: `ai-card-pill ${meta.pillClass}` }, svgIcon('ban', { size: 12 }), ' 规则拦截')
                    : el('span', { className: `ai-card-pill ${meta.pillClass}` }, meta.pillText),
                  el('span', { className: 'ai-card-title' }, cardTitle),
                  targetPath && targetPath !== cardTitle
                    ? el('span', { className: 'ai-card-path ai-mono' }, targetPath)
                    : null,
                ),
                el(
                  'div',
                  { className: 'ai-card-head-right' },
                  el(
                    'span',
                    { className: `ai-status-tag ${meta.accentClass}` },
                    isSkuReview ? '人工修改后手动确认保存' : meta.defaultTag,
                  ),
                  controlEl,
                ),
              ),
              isSkuReview
                ? getOrCreateSkuReviewBody(id, card)
                : renderCardBody(card, kind, resolveMediaUrl),
            );
            if (selectable) {
              nextCardUiById.set(id, { cardEl, checkboxEl });
            }
            return cardEl;
          }),
    );

    const imageReviewHintEl =
      imageReviewItems.length > 0
        ? el(
            'div',
            { className: 'ai-bottom-yellow-hint' },
            svgIcon('alert', { size: 14 }),
            ` 图片提示：${imageReviewItems
              .map((item) => item.card?.title || '图片画面可按需在素材库中人工目检')
              .join('；')}（主图默认沿用原始顺序，如需排除水印/买家秀可随时在素材库处理）`,
          )
        : null;

    const summaryStrongEl = el('strong', null, summary.summaryText);
    const confirmBtnEl = el(
      'button',
      {
        type: 'button',
        className: 'dash-btn dash-btn-primary ai-confirm-btn',
        disabled: submitting || summary.selectedCount === 0,
        onClick: async () => {
          if (submitting || selection.getSummary().selectedCount === 0) return;
          submitting = true;
          confirmError = '';
          renderView();
          try {
            const payload = selection.buildConfirmPayload(proposalId);
            await onConfirm?.(payload);
          } catch (err) {
            confirmError = err?.message || '提交确认失败';
          } finally {
            submitting = false;
            renderView();
          }
        },
      },
      submitting ? '正在采纳所选变更...' : '确认采纳所选变更',
    );

    const footerEl = el(
      'div',
      { className: 'ai-diff-footer' },
      el(
        'div',
        { className: 'ai-diff-summary' },
        summaryStrongEl,
        confirmError ? el('div', { className: 'ai-confirm-error' }, confirmError) : null,
      ),
      el(
        'div',
        { className: 'ai-diff-footer-actions' },
        onClose
          ? el(
              'button',
              {
                type: 'button',
                className: 'dash-btn',
                disabled: submitting,
                onClick: () => onClose(),
              },
              '取消',
            )
          : null,
        confirmBtnEl,
      ),
    );

    cardUiById = nextCardUiById;
    footerSummaryStrongEl = summaryStrongEl;
    footerConfirmBtnEl = confirmBtnEl;
    renderedListEl = listEl;

    if (imageReviewHintEl) {
      replaceChildrenStable(container, headerEl, toolbarEl, listEl, imageReviewHintEl, footerEl);
    } else {
      replaceChildrenStable(container, headerEl, toolbarEl, listEl, footerEl);
    }
    if (prevListScrollTop > 0 && typeof listEl.scrollTop === 'number') {
      listEl.scrollTop = prevListScrollTop;
    }
  }

  renderView();
  return {
    element: container,
    selection,
    rerender: renderView,
  };
}
