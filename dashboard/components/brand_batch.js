/**
 * 批量品牌工具：品牌识别助手弹窗 + 勾选批量设置预览确认弹窗（纯规则，人工勾选确认，单事务可撤销，零 innerHTML）。
 */

import { UNSET_BRAND_ID } from '../../shared/protocol.js';
import { appendChildren, clearNode, el } from '../../shared/dom_primitives.js';
import {
  createBrandSelect,
  describeBrandPublishBehavior,
  findBrandById,
  renderBrandBadge,
} from './brand_select.js';

/**
 * 品牌识别助手弹窗：扫描商品（默认仅未设置）→ 纯规则信号匹配 → 逐行预览/改选 → 勾选确认应用。
 */
export function renderBrandSuggestModal({
  loadSuggest,
  brands = [],
  onCreateBrand = null,
  onApplyBatch,
  onClose,
} = {}) {
  let brandList = Array.isArray(brands) ? [...brands] : [];
  let onlyUnset = true;
  let loading = true;
  let applying = false;
  let errorText = '';
  let rows = []; // [{ ...suggestItem, checked: bool, targetBrandId: string }]
  let quickTargetBrandId = brandList.find((b) => b.kind === 'brand' && b.status === 'active')?.brand_id || UNSET_BRAND_ID;

  const backdrop = el('div', {
    className: 'dash-modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': '品牌识别助手',
    dataset: { modal: 'brand-suggest', busy: 'false' },
    onClick: (e) => {
      if (e.target === backdrop && !applying) onClose?.();
    },
  });
  const dialog = el('div', { className: 'dash-modal dash-modal-xl brand-suggest-modal' });
  backdrop.append(dialog);

  async function refreshSuggest() {
    loading = true;
    errorText = '';
    draw();
    try {
      const res = await loadSuggest({ only_unset: onlyUnset });
      if (Array.isArray(res?.brands) && res.brands.length > 0) {
        brandList = res.brands;
        if (!quickTargetBrandId) {
          quickTargetBrandId = brandList.find((b) => b.kind === 'brand' && b.status === 'active')?.brand_id || UNSET_BRAND_ID;
        }
      }
      rows = (Array.isArray(res?.items) ? res.items : []).map((it) => ({
        ...it,
        checked: Boolean(it.selected_by_default && it.suggested_brand_id),
        targetBrandId: String(it.suggested_brand_id || ''),
      }));
    } catch (err) {
      errorText = `加载识别建议失败：${err?.message || err}`;
      rows = [];
    } finally {
      loading = false;
      draw();
    }
  }

  async function handleCreateBrandProxy(payload) {
    if (!onCreateBrand) return null;
    const created = await onCreateBrand(payload);
    if (created?.brand_id && !brandList.some((b) => b.brand_id === created.brand_id)) {
      brandList = [...brandList, created];
    }
    return created;
  }

  async function handleConfirmApply() {
    const selected = rows.filter((r) => r.checked && r.targetBrandId !== r.current_brand_id);
    if (selected.length === 0 || applying) return;
    applying = true;
    errorText = '';
    draw();
    try {
      const result = await onApplyBatch?.({
        items: selected.map((r) => ({ core_id: r.core_id, brand_id: r.targetBrandId })),
      });
      applying = false;
      onClose?.(result);
    } catch (err) {
      applying = false;
      errorText = `批量写入失败：${err?.message || err}`;
      draw();
    }
  }

  function applyQuickBrandToUnchecked() {
    if (!quickTargetBrandId) return;
    let changed = false;
    for (const r of rows) {
      if (!r.checked) {
        r.targetBrandId = quickTargetBrandId;
        r.checked = true;
        changed = true;
      }
    }
    if (changed) draw();
  }

  function draw() {
    backdrop.setAttribute?.('data-busy', applying ? 'true' : 'false');
    const prevTableScrollTop = Number(dialog.querySelector?.('.brand-suggest-table-wrap')?.scrollTop || 0);
    const prevBodyScrollTop = Number(dialog.querySelector?.('.dash-modal-body')?.scrollTop || 0);
    clearNode(dialog);
    const checkedCount = rows.filter((r) => r.checked && r.targetBrandId !== r.current_brand_id).length;
    const recommendedCount = rows.filter((r) => r.selected_by_default).length;
    const uncheckedCount = rows.filter((r) => !r.checked).length;

    const quickSelect = createBrandSelect({
      brands: brandList,
      value: quickTargetBrandId,
      allowUnset: false,
      compact: true,
      ariaLabel: '快捷批量目标品牌',
      onCreateBrand: onCreateBrand ? handleCreateBrandProxy : null,
      onChange: (nextId) => {
        quickTargetBrandId = nextId;
      },
    });

    appendChildren(
      dialog,
      el(
        'div',
        { className: 'dash-modal-header' },
        el(
          'div',
          null,
          el('h3', { className: 'dash-modal-heading' }, '品牌识别助手'),
          el(
            'div',
            { className: 'dash-modal-subtitle' },
            '按店铺名、历史资料包/草稿品牌与标题做纯规则预匹配（不调用 AI）；高置信度默认勾选，确认后单事务写入且支持一键撤销。',
          ),
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-modal-close-btn',
            'aria-label': '关闭弹窗',
            disabled: applying,
            onClick: () => onClose?.(),
          },
          '×',
        ),
      ),
      el(
        'div',
        { className: 'dash-modal-body' },
        el(
          'div',
          { className: 'brand-suggest-toolbar' },
          el(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
            el(
              'span',
              { className: 'brand-stat-pill dash-mono' },
              `扫描 ${rows.length} 款 · 推荐 ${recommendedCount} 款 · 待确认 ${rows.length - recommendedCount} 款`,
            ),
            el(
              'label',
              { className: 'brand-toggle-pill' },
              el('input', {
                type: 'checkbox',
                checked: !onlyUnset,
                disabled: loading || applying,
                onChange: (e) => {
                  onlyUnset = !e.target.checked;
                  void refreshSuggest();
                },
              }),
              el('span', null, '包含已设置品牌的商品'),
            ),
          ),
          rows.length > 0 && uncheckedCount > 0
            ? el(
                'div',
                { className: 'brand-quick-assign' },
                el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, `其余 ${uncheckedCount} 款一键设为：`),
                quickSelect.element,
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-sm',
                    disabled: applying || !quickTargetBrandId,
                    onClick: applyQuickBrandToUnchecked,
                  },
                  '套用到未勾选项',
                ),
              )
            : null,
        ),
        errorText ? el('div', { className: 'dash-notice err' }, errorText) : null,
        loading
          ? el('div', { className: 'dash-empty' }, '正在扫描商品店铺与历史资料包品牌线索...')
          : rows.length === 0
            ? el(
                'div',
                { className: 'dash-empty' },
                onlyUnset ? '当前全部商品均已设置品牌，无需批量补齐。' : '当前商品库为空。',
              )
            : el(
                'div',
                { className: 'brand-suggest-table-wrap' },
                el(
                  'table',
                  { className: 'dash-table dash-table-compact' },
                  el(
                    'thead',
                    null,
                    el(
                      'tr',
                      null,
                      el(
                        'th',
                        { style: { width: '36px' } },
                        el('input', {
                          type: 'checkbox',
                          'aria-label': '全选',
                          checked: rows.length > 0 && rows.every((r) => r.checked),
                          onChange: (e) => {
                            const next = Boolean(e.target.checked);
                            for (const r of rows) {
                              if (next && !r.targetBrandId && quickTargetBrandId) {
                                r.targetBrandId = quickTargetBrandId;
                              }
                              r.checked = next && Boolean(r.targetBrandId !== r.current_brand_id);
                            }
                            draw();
                          },
                        }),
                      ),
                      el('th', null, '商品 / 店铺'),
                      el('th', null, '识别依据'),
                      el('th', null, '当前 → 目标品牌'),
                    ),
                  ),
                  el(
                    'tbody',
                    null,
                    ...rows.map((row) => {
                      const currentBrand = findBrandById(brandList, row.current_brand_id);
                      const rowSelect = createBrandSelect({
                        brands: brandList,
                        value: row.targetBrandId,
                        allowUnset: true,
                        compact: true,
                        ariaLabel: `设置 ${row.core_id} 目标品牌`,
                        onCreateBrand: onCreateBrand ? handleCreateBrandProxy : null,
                        onChange: (nextId) => {
                          row.targetBrandId = nextId;
                          row.checked = nextId !== row.current_brand_id;
                          draw();
                        },
                      });
                      const signals = Array.isArray(row.signals) ? row.signals : [];
                      return el(
                        'tr',
                        { className: row.checked ? 'is-row-checked' : '' },
                        el(
                          'td',
                          null,
                          el('input', {
                            type: 'checkbox',
                            checked: row.checked,
                            disabled: applying,
                            onChange: (e) => {
                              row.checked = Boolean(e.target.checked);
                              if (row.checked && !row.targetBrandId && quickTargetBrandId) {
                                row.targetBrandId = quickTargetBrandId;
                              }
                              draw();
                            },
                          }),
                        ),
                        el(
                          'td',
                          null,
                          el('div', { style: { fontWeight: '600', fontSize: '13px' } }, row.title || row.core_id),
                          el(
                            'div',
                            { className: 'dash-item-meta' },
                            el('span', { className: 'dash-meta-badge is-shop' }, `店铺 ${row.source_shop_name || '其他'}`),
                            row.specific_model
                              ? el('span', { className: 'dash-meta-badge dash-mono is-model' }, row.specific_model)
                              : null,
                          ),
                        ),
                        el(
                          'td',
                          null,
                          signals.length > 0
                            ? el(
                                'div',
                                { className: 'brand-signal-list' },
                                ...signals.map((sig) =>
                                  el(
                                    'span',
                                    { className: `brand-signal-chip is-${sig.weight || 'medium'}` },
                                    sig.label,
                                  ),
                                ),
                              )
                            : el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '未命中自动规则，请人工确认'),
                        ),
                        el(
                          'td',
                          null,
                          el(
                            'div',
                            { className: 'brand-diff-cell' },
                            renderBrandBadge(currentBrand, { compact: true }),
                            el('span', { className: 'dash-muted' }, '→'),
                            rowSelect.element,
                          ),
                        ),
                      );
                    }),
                  ),
                ),
              ),
      ),
      el(
        'div',
        { className: 'dash-modal-footer' },
        el(
          'span',
          { className: 'dash-muted', style: { fontSize: '12px' } },
          `已勾选 ${checkedCount} 款商品（单事务写入，支持一键撤销，不自动重整资料包）`,
        ),
        el(
          'div',
          { style: { display: 'flex', gap: '8px' } },
          el(
            'button',
            { type: 'button', className: 'dash-btn', disabled: applying, onClick: () => onClose?.() },
            '取消',
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-primary',
              disabled: applying || checkedCount === 0,
              onClick: () => void handleConfirmApply(),
            },
            applying ? '写入中...' : `确认应用所选 (${checkedCount} 款)`,
          ),
        ),
      ),
    );
    const nextTableWrap = dialog.querySelector?.('.brand-suggest-table-wrap');
    if (prevTableScrollTop > 0 && nextTableWrap && typeof nextTableWrap.scrollTop === 'number') {
      nextTableWrap.scrollTop = prevTableScrollTop;
    }
    const nextModalBody = dialog.querySelector?.('.dash-modal-body');
    if (prevBodyScrollTop > 0 && nextModalBody && typeof nextModalBody.scrollTop === 'number') {
      nextModalBody.scrollTop = prevBodyScrollTop;
    }
  }

  void refreshSuggest();
  return backdrop;
}

/**
 * 商品总览勾选批量设置品牌确认弹窗（原品牌 → 目标品牌预览）。
 */
export function renderBatchAssignModal({
  products = [],
  brands = [],
  targetBrandId = UNSET_BRAND_ID,
  onConfirm,
  onClose,
} = {}) {
  let busy = false;
  let errorText = '';
  const targetBrand = findBrandById(brands, targetBrandId);
  const effectiveItems = products.filter((p) => String(p.brand_id || '') !== String(targetBrandId || ''));

  const backdrop = el('div', {
    className: 'dash-modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': '确认批量设置品牌',
    dataset: { modal: 'brand-batch-confirm', busy: 'false' },
    onClick: (e) => {
      if (e.target === backdrop && !busy) onClose?.();
    },
  });
  const dialog = el('div', { className: 'dash-modal dash-modal-wide' });
  backdrop.append(dialog);

  async function confirm() {
    if (busy || effectiveItems.length === 0) return;
    busy = true;
    errorText = '';
    draw();
    try {
      const result = await onConfirm?.(
        effectiveItems.map((p) => p.core_id),
        String(targetBrandId || ''),
      );
      busy = false;
      onClose?.(result);
    } catch (err) {
      busy = false;
      errorText = `批量设置失败：${err?.message || err}`;
      draw();
    }
  }

  function draw() {
    backdrop.setAttribute?.('data-busy', busy ? 'true' : 'false');
    clearNode(dialog);
    appendChildren(
      dialog,
      el(
        'div',
        { className: 'dash-modal-header' },
        el(
          'div',
          null,
          el('h3', { className: 'dash-modal-heading' }, `确认批量设置品牌（${effectiveItems.length} 款变更）`),
          el(
            'div',
            { className: 'dash-modal-subtitle', style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
            '目标：',
            renderBrandBadge(targetBrand, { compact: true }),
            el('span', null, describeBrandPublishBehavior(targetBrand)),
          ),
        ),
        el(
          'button',
          { type: 'button', className: 'dash-modal-close-btn', 'aria-label': '关闭弹窗', disabled: busy, onClick: () => onClose?.() },
          '×',
        ),
      ),
      el(
        'div',
        { className: 'dash-modal-body' },
        errorText ? el('div', { className: 'dash-notice err' }, errorText) : null,
        el(
          'div',
          { className: 'brand-batch-preview-list' },
          ...products.map((p) => {
            const cur = findBrandById(brands, p.brand_id) || p.brand || null;
            const unchanged = String(p.brand_id || '') === String(targetBrandId || '');
            return el(
              'div',
              { className: `brand-batch-preview-row ${unchanged ? 'is-unchanged' : ''}` },
              el('span', { className: 'brand-batch-preview-title' }, p.title || p.core_id),
              el(
                'span',
                { className: 'brand-diff-cell' },
                renderBrandBadge(cur, { compact: true }),
                el('span', { className: 'dash-muted' }, '→'),
                unchanged
                  ? el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '无变化（跳过）')
                  : renderBrandBadge(targetBrand, { compact: true }),
              ),
            );
          }),
        ),
      ),
      el(
        'div',
        { className: 'dash-modal-footer' },
        el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, '写入后可在顶部提示条一键撤销'),
        el(
          'div',
          { style: { display: 'flex', gap: '8px' } },
          el('button', { type: 'button', className: 'dash-btn', disabled: busy, onClick: () => onClose?.() }, '取消'),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-primary',
              disabled: busy || effectiveItems.length === 0,
              onClick: () => void confirm(),
            },
            busy ? '写入中...' : `确认写入（${effectiveItems.length} 款，可撤销）`,
          ),
        ),
      ),
    );
  }

  draw();
  return backdrop;
}
