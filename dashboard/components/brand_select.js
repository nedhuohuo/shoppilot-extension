/**
 * 品牌枚举徽章、可搜索下拉选择器与品牌管理弹窗（零 innerHTML）。
 *
 * 状态语义：
 * - 未设置（brand_id === ''）：黄色提示，打包仅黄色警告不阻塞；
 * - 品牌（kind === 'brand'）：三平台统一回写 publish_name（如 DemoBrand/示例品牌），并拥有独立知识库分区。
 */

import { UNSET_BRAND_ID } from '../../shared/protocol.js';
import { appendChildren, clearNode, el } from '../../shared/dom_primitives.js';

export const BRAND_KIND_LABELS = Object.freeze({
  brand: '品牌',
  unset: '未设置',
});

export function normalizeBrandSearchKey(raw) {
  return String(raw || '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
}

export function findBrandById(brands, brandId) {
  const clean = String(brandId || '').trim();
  if (!clean) return null;
  const list = Array.isArray(brands) ? brands : [];
  return list.find((b) => String(b?.brand_id || '') === clean) || null;
}

export function formatBrandLabel(brand) {
  if (!brand || !String(brand.brand_id || '').trim()) {
    return '未设置';
  }
  return String(brand.name || '').trim() || brand.brand_id;
}

export function describeBrandPublishBehavior(brand) {
  if (!brand || !String(brand.brand_id || '').trim()) {
    return '品牌未设置 · 打包仅黄色提醒（不阻塞），建议选择所属品牌';
  }
  const pub = String(brand.publish_name || brand.name || '').trim();
  return `三平台统一回写：${pub}`;
}

export function renderBrandBadge(brand, { compact = false, onClick = null, title = '' } = {}) {
  const hasBrand = Boolean(brand && String(brand.brand_id || '').trim());
  const toneClass = hasBrand ? 'is-brand' : 'is-unset';
  let label = hasBrand ? formatBrandLabel(brand) : '未设置';
  if (hasBrand && brand.status === 'archived') {
    label = `${label} · 已归档`;
  }
  const tagName = typeof onClick === 'function' ? 'button' : 'span';
  const attrs = {
    className: `brand-badge ${toneClass} ${compact ? 'is-compact' : ''} ${typeof onClick === 'function' ? 'is-clickable' : ''}`,
    title: title || describeBrandPublishBehavior(brand),
  };
  if (tagName === 'button') {
    attrs.type = 'button';
    attrs.onClick = onClick;
  }
  return el(
    tagName,
    attrs,
    el('span', { className: `brand-dot ${toneClass}`, 'aria-hidden': 'true' }),
    el('span', null, label),
  );
}

function brandMatchesQuery(brand, normQuery) {
  if (!normQuery) return true;
  const hay = [
    brand?.name,
    brand?.publish_name,
    ...(Array.isArray(brand?.aliases) ? brand.aliases : []),
  ]
    .map(normalizeBrandSearchKey)
    .join(' ');
  return hay.includes(normQuery);
}

/**
 * 全局复用品牌下拉组件（搜索 + 行内新建品牌 + 409 冲突一键改选）。
 */
export function createBrandSelect({
  brands = [],
  value = UNSET_BRAND_ID,
  onChange = null,
  onCreateBrand = null,
  allowUnset = true,
  disabled = false,
  compact = false,
  ariaLabel = '选择品牌',
} = {}) {
  let brandList = Array.isArray(brands) ? [...brands] : [];
  let currentValue = String(value || '').trim();
  let isOpen = false;
  let searchQuery = '';
  let createMode = false;
  let createName = '';
  let createPublishName = '';
  let createAliases = '';
  let createDesc = '';
  let createBusy = false;
  let createError = '';
  let conflictBrand = null;

  const root = el('div', {
    className: `brand-select ${compact ? 'is-compact' : ''}`,
    dataset: { role: 'brand-select' },
  });

  const triggerEl = el('button', {
    type: 'button',
    className: 'brand-select-trigger',
    disabled: Boolean(disabled),
    'aria-label': ariaLabel,
    'aria-expanded': 'false',
    onClick: (e) => {
      e?.stopPropagation?.();
      if (disabled) return;
      isOpen = !isOpen;
      if (isOpen) {
        searchQuery = '';
        createMode = false;
        createError = '';
        conflictBrand = null;
        bindOutsideClick();
      } else {
        unbindOutsideClick();
      }
      renderAll();
    },
  });

  const popoverHost = el('div', { className: 'brand-select-popover-host' });
  appendChildren(root, triggerEl, popoverHost);

  const handleOutsideClick = (evt) => {
    if (!isOpen) return;
    if (root.isConnected === false) {
      unbindOutsideClick();
      return;
    }
    if (root.contains && evt?.target && root.contains(evt.target)) return;
    close();
  };

  const handlePopoverKeydown = (evt) => {
    if (!isOpen) return;
    if (root.isConnected === false) {
      unbindOutsideClick();
      return;
    }
    if (evt?.key === 'Escape') {
      evt.preventDefault?.();
      evt.stopPropagation?.();
      evt.stopImmediatePropagation?.();
      close();
      triggerEl.focus?.();
    }
  };

  function bindOutsideClick() {
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('click', handleOutsideClick);
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', handlePopoverKeydown, true);
    }
  }

  function unbindOutsideClick() {
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('click', handleOutsideClick);
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('keydown', handlePopoverKeydown, true);
    }
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    createMode = false;
    createError = '';
    conflictBrand = null;
    unbindOutsideClick();
    renderAll();
  }

  function selectValue(nextId) {
    const clean = String(nextId || '').trim();
    currentValue = clean;
    isOpen = false;
    createMode = false;
    createError = '';
    conflictBrand = null;
    unbindOutsideClick();
    renderAll();
    const resolved = findBrandById(brandList, clean);
    onChange?.(clean, resolved);
  }

  function renderTrigger() {
    clearNode(triggerEl);
    triggerEl.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    const selected = findBrandById(brandList, currentValue);
    appendChildren(
      triggerEl,
      renderBrandBadge(selected, { compact }),
      el('span', { className: 'brand-select-caret' }, isOpen ? '▴' : '▾'),
    );
  }

  function renderOptionList(listContainer) {
    clearNode(listContainer);
    const normQ = normalizeBrandSearchKey(searchQuery);
    const activeBrands = brandList.filter((b) => String(b?.status || 'active') === 'active');
    const matched = activeBrands.filter((b) => brandMatchesQuery(b, normQ));
    const selectedArchived = findBrandById(brandList, currentValue);

    if (allowUnset && (!normQ || normalizeBrandSearchKey('未设置').includes(normQ))) {
      listContainer.append(
        el(
          'button',
          {
            type: 'button',
            className: `brand-select-opt ${currentValue === UNSET_BRAND_ID ? 'is-selected' : ''}`,
            dataset: { brandId: UNSET_BRAND_ID },
            onClick: () => selectValue(UNSET_BRAND_ID),
          },
          el(
            'span',
            { className: 'brand-select-opt-main' },
            el(
              'span',
              { className: 'brand-select-opt-title' },
              el('span', { className: 'brand-dot is-unset', 'aria-hidden': 'true' }),
              '未设置',
            ),
          ),
          el('span', { className: 'brand-select-opt-meta' }, '默认'),
        ),
      );
    }

    if (selectedArchived && selectedArchived.status === 'archived') {
      listContainer.append(
        el('div', { className: 'brand-select-group-title' }, '当前已归档品牌'),
        el(
          'button',
          {
            type: 'button',
            className: 'brand-select-opt is-selected',
            dataset: { brandId: selectedArchived.brand_id },
            onClick: () => selectValue(selectedArchived.brand_id),
          },
          el('span', { className: 'brand-select-opt-main' }, formatBrandLabel(selectedArchived)),
          el('span', { className: 'brand-select-opt-meta' }, '已归档'),
        ),
      );
    }

    if (matched.length > 0) {
      listContainer.append(el('div', { className: 'brand-select-group-title' }, '品牌列表 · 三平台统一回写'));
      for (const b of matched) {
        const aliasesText = Array.isArray(b.aliases) && b.aliases.length > 0 ? b.aliases.slice(0, 3).join(' / ') : '';
        const pubText = b.publish_name && b.publish_name !== b.name ? `回写: ${b.publish_name}` : '';
        const subText = [pubText, aliasesText].filter(Boolean).join(' · ');
        listContainer.append(
          el(
            'button',
            {
              type: 'button',
              className: `brand-select-opt ${currentValue === b.brand_id ? 'is-selected' : ''}`,
              dataset: { brandId: b.brand_id },
              onClick: () => selectValue(b.brand_id),
            },
            el(
              'span',
              { className: 'brand-select-opt-main' },
              el(
                'span',
                { className: 'brand-select-opt-title' },
                el('span', { className: 'brand-dot is-brand', 'aria-hidden': 'true' }),
                b.name,
              ),
              subText ? el('span', { className: 'brand-select-opt-sub' }, subText) : null,
            ),
            el('span', { className: 'brand-select-opt-meta dash-mono' }, `${Number(b.product_count || 0)} 款`),
          ),
        );
      }
    }

    if (matched.length === 0 && normQ) {
      listContainer.append(
        el('div', { className: 'brand-select-empty' }, `未找到匹配「${searchQuery.trim()}」的品牌`),
      );
    }
  }

  async function submitCreate() {
    if (!onCreateBrand || createBusy) return;
    const cleanName = createName.trim();
    if (!cleanName) {
      createError = '请输入品牌名称';
      renderPopover();
      return;
    }
    createBusy = true;
    createError = '';
    conflictBrand = null;
    renderPopover();
    try {
      const payload = {
        name: cleanName,
        kind: 'brand',
        publish_name: createPublishName.trim() || cleanName,
        aliases: createAliases.trim(),
        description: createDesc.trim(),
      };
      const created = await onCreateBrand(payload);
      if (created && created.brand_id) {
        if (!brandList.some((b) => b.brand_id === created.brand_id)) {
          brandList = [...brandList, created];
        }
        createBusy = false;
        selectValue(created.brand_id);
        return;
      }
      createBusy = false;
      renderPopover();
    } catch (err) {
      createBusy = false;
      createError = err?.message || String(err);
      conflictBrand = err?.payload?.conflict || null;
      renderPopover();
    }
  }

  function renderPopover() {
    clearNode(popoverHost);
    if (!isOpen) return;

    const popover = el('div', {
      className: 'brand-select-popover',
      onClick: (e) => e?.stopPropagation?.(),
    });

    if (createMode) {
      appendChildren(
        popover,
        el(
          'div',
          { className: 'brand-create-head' },
          el('strong', null, '新建品牌'),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              onClick: () => {
                createMode = false;
                createError = '';
                conflictBrand = null;
                renderPopover();
              },
            },
            '返回',
          ),
        ),
        el(
          'div',
          { className: 'brand-create-form' },
          el(
            'label',
            { className: 'dash-field' },
            el('span', { className: 'dash-field-label' }, '品牌显示名称'),
            el('input', {
              type: 'text',
              className: 'dash-input',
              placeholder: '例如：示例品牌',
              value: createName,
              onInput: (e) => {
                createName = e.target.value;
              },
            }),
          ),
          el(
            'label',
            { className: 'dash-field' },
            el('span', { className: 'dash-field-label' }, '三平台统一回写文本（留空则同名称）'),
            el('input', {
              type: 'text',
              className: 'dash-input',
              placeholder: '例如：DemoBrand/示例品牌',
              value: createPublishName,
              onInput: (e) => {
                createPublishName = e.target.value;
              },
            }),
          ),
          el(
            'label',
            { className: 'dash-field' },
            el('span', { className: 'dash-field-label' }, '识别别名（选填，逗号分隔）'),
            el('input', {
              type: 'text',
              className: 'dash-input',
              placeholder: '例如：DemoBrand, 示例品牌',
              value: createAliases,
              onInput: (e) => {
                createAliases = e.target.value;
              },
            }),
          ),
          createError
            ? el(
                'div',
                { className: 'dash-notice err', style: { margin: '4px 0', padding: '8px 10px' } },
                el('div', null, createError),
                conflictBrand?.brand_id
                  ? el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-sm',
                        style: { marginTop: '6px' },
                        onClick: () => selectValue(conflictBrand.brand_id),
                      },
                      `改选「${conflictBrand.name}」`,
                    )
                  : null,
              )
            : null,
          el(
            'div',
            { className: 'brand-create-actions' },
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-primary dash-btn-sm',
                disabled: createBusy,
                onClick: () => void submitCreate(),
              },
              createBusy ? '创建中...' : '创建并选中',
            ),
          ),
        ),
      );
      popoverHost.append(popover);
      return;
    }

    const optionsListEl = el('div', { className: 'brand-select-list' });
    const searchEl = el('input', {
      type: 'search',
      className: 'dash-input brand-select-search',
      placeholder: '搜索品牌 / 别名...',
      value: searchQuery,
      onInput: (e) => {
        searchQuery = e.target.value;
        renderOptionList(optionsListEl);
        updateFooterLabels();
      },
    });

    renderOptionList(optionsListEl);

    const createBrandBtn = el('button', {
      type: 'button',
      className: 'brand-select-create-btn',
      dataset: { createKind: 'brand' },
      onClick: () => {
        createMode = true;
        createName = searchQuery.trim();
        createPublishName = '';
        createAliases = '';
        createDesc = '';
        createError = '';
        conflictBrand = null;
        renderPopover();
      },
    });

    function updateFooterLabels() {
      const q = searchQuery.trim();
      createBrandBtn.textContent = q ? `＋ 新建品牌「${q}」` : '＋ 新建品牌';
    }
    updateFooterLabels();

    appendChildren(
      popover,
      el('div', { className: 'brand-select-search-wrap' }, searchEl),
      optionsListEl,
      typeof onCreateBrand === 'function'
        ? el('div', { className: 'brand-select-footer' }, createBrandBtn)
        : null,
    );
    popoverHost.append(popover);
  }

  function renderAll() {
    renderTrigger();
    renderPopover();
  }

  renderAll();

  return {
    element: root,
    getValue: () => currentValue,
    setValue: (nextId) => {
      currentValue = String(nextId || '').trim();
      renderAll();
    },
    setBrands: (nextBrands) => {
      brandList = Array.isArray(nextBrands) ? [...nextBrands] : [];
      renderAll();
    },
    close,
  };
}

/**
 * 品牌管理弹窗（新建 / 编辑名称·别名·回写文本 / 归档 / 删除）。
 */
export function renderBrandManagerModal({
  brands = [],
  onCreateBrand,
  onUpdateBrand,
  onDeleteBrand,
  onClose,
} = {}) {
  let brandList = Array.isArray(brands) ? [...brands] : [];
  let showArchived = false;
  let editingId = null;
  let editForm = null;
  let creating = false;
  let createForm = null;
  let confirmingDeleteId = null;
  let busy = false;
  let modalNotice = null;
  let escBound = false;

  const backdrop = el('div', {
    className: 'dash-modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': '品牌管理',
    dataset: { modal: 'brand-manager', busy: 'false' },
    onClick: (e) => {
      if (e.target === backdrop && !busy) closeModal();
    },
  });
  const dialog = el('div', { className: 'dash-modal dash-modal-wide brand-manager-modal' });
  backdrop.append(dialog);

  const handleModalKeydown = (e) => {
    if (backdrop.isConnected === false) {
      unbindEscape();
      return;
    }
    if (e?.key === 'Escape') {
      e.preventDefault?.();
      e.stopImmediatePropagation?.();
      if (!busy) closeModal();
    }
  };

  function bindEscape() {
    if (escBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    window.addEventListener('keydown', handleModalKeydown);
    escBound = true;
  }

  function unbindEscape() {
    if (!escBound || typeof window === 'undefined' || typeof window.removeEventListener !== 'function') return;
    window.removeEventListener('keydown', handleModalKeydown);
    escBound = false;
  }

  function closeModal() {
    if (busy) return;
    unbindEscape();
    onClose?.();
  }

  bindEscape();

  function startCreate() {
    editingId = null;
    editForm = null;
    confirmingDeleteId = null;
    creating = true;
    createForm = {
      name: '',
      publish_name: '',
      aliases: '',
      description: '',
    };
    modalNotice = null;
    draw();
  }

  function startEdit(brand) {
    creating = false;
    createForm = null;
    confirmingDeleteId = null;
    editingId = brand.brand_id;
    editForm = {
      name: brand.name || '',
      publish_name: brand.publish_name || '',
      aliases: Array.isArray(brand.aliases) ? brand.aliases.join(', ') : '',
      description: brand.description || '',
      origPublishName: brand.publish_name || '',
    };
    modalNotice = null;
    draw();
  }

  async function submitCreate() {
    if (!createForm || busy) return;
    busy = true;
    modalNotice = null;
    draw();
    try {
      const created = await onCreateBrand?.({
        kind: 'brand',
        name: createForm.name.trim(),
        publish_name: createForm.publish_name.trim() || createForm.name.trim(),
        aliases: createForm.aliases.trim(),
        description: createForm.description.trim(),
      });
      if (created?.brand_id) {
        brandList = [...brandList.filter((b) => b.brand_id !== created.brand_id), created];
      }
      creating = false;
      createForm = null;
      modalNotice = { tone: 'ok', text: `已新建「${created?.name || '品牌'}」` };
    } catch (err) {
      modalNotice = { tone: 'err', text: err?.message || String(err) };
    } finally {
      busy = false;
      draw();
    }
  }

  async function submitEdit(brand) {
    if (!editForm || busy) return;
    busy = true;
    modalNotice = null;
    draw();
    try {
      const payload = {
        brand_id: brand.brand_id,
        kind: 'brand',
        name: editForm.name.trim(),
        publish_name: editForm.publish_name.trim() || editForm.name.trim(),
        aliases: editForm.aliases.trim(),
        description: editForm.description.trim(),
      };
      const updated = await onUpdateBrand?.(payload);
      if (updated?.brand_id) {
        brandList = brandList.map((b) => (b.brand_id === updated.brand_id ? updated : b));
      }
      editingId = null;
      editForm = null;
      modalNotice = { tone: 'ok', text: `已保存「${updated?.name || brand.name}」` };
    } catch (err) {
      modalNotice = { tone: 'err', text: err?.message || String(err) };
    } finally {
      busy = false;
      draw();
    }
  }

  async function toggleArchive(brand) {
    if (busy) return;
    busy = true;
    modalNotice = null;
    draw();
    try {
      const nextStatus = brand.status === 'archived' ? 'active' : 'archived';
      const updated = await onUpdateBrand?.({ brand_id: brand.brand_id, status: nextStatus });
      if (updated?.brand_id) {
        brandList = brandList.map((b) => (b.brand_id === updated.brand_id ? updated : b));
      }
      modalNotice = {
        tone: 'ok',
        text: nextStatus === 'archived' ? `已归档「${brand.name}」` : `已重新启用「${brand.name}」`,
      };
    } catch (err) {
      modalNotice = { tone: 'err', text: err?.message || String(err) };
    } finally {
      busy = false;
      draw();
    }
  }

  async function handleDelete(brand) {
    if (busy) return;
    busy = true;
    modalNotice = null;
    draw();
    try {
      await onDeleteBrand?.(brand.brand_id);
      brandList = brandList.filter((b) => b.brand_id !== brand.brand_id);
      modalNotice = { tone: 'ok', text: `已删除「${brand.name}」` };
    } catch (err) {
      modalNotice = { tone: 'err', text: err?.message || String(err) };
    } finally {
      busy = false;
      draw();
    }
  }

  function draw() {
    backdrop.setAttribute?.('data-busy', busy ? 'true' : 'false');
    clearNode(dialog);
    const visible = brandList.filter((b) => showArchived || b.status === 'active');

    const renderRow = (b) => {
      const isEditing = editingId === b.brand_id && editForm;
      const canDelete = Number(b.product_count || 0) === 0 && Number(b.doc_count || 0) === 0;
      if (isEditing) {
        const hasLinkedProducts = Number(b.product_count || 0) > 0;
        const computeBehaviorWillChange = () =>
          (editForm.publish_name.trim() || editForm.name.trim()) !== editForm.origPublishName;
        const warnBannerEl = hasLinkedProducts
          ? el(
              'div',
              {
                className: 'dash-notice warn',
                style: {
                  marginTop: '10px',
                  padding: '8px 12px',
                  display: computeBehaviorWillChange() ? '' : 'none',
                },
              },
              `变更回写文本将把已关联的 ${b.product_count} 款商品标记为「核心有更新」，提醒你按需手动重整资料包。`,
            )
          : null;
        const syncWarnBanner = () => {
          if (!warnBannerEl) return;
          warnBannerEl.style.display = computeBehaviorWillChange() ? '' : 'none';
        };
        return el(
          'div',
          { className: 'brand-inline-editor' },
          el(
            'div',
            { className: 'dash-form-grid' },
            el(
              'label',
              { className: 'dash-field' },
              el('span', { className: 'dash-field-label' }, '品牌名称'),
              el('input', {
                type: 'text',
                className: 'dash-input',
                value: editForm.name,
                onInput: (e) => {
                  editForm.name = e.target.value;
                  syncWarnBanner();
                },
              }),
            ),
            el(
              'label',
              { className: 'dash-field' },
              el('span', { className: 'dash-field-label' }, '三平台统一回写文本'),
              el('input', {
                type: 'text',
                className: 'dash-input',
                value: editForm.publish_name,
                onInput: (e) => {
                  editForm.publish_name = e.target.value;
                  syncWarnBanner();
                },
              }),
            ),
            el(
              'label',
              { className: 'dash-field dash-field-full' },
              el('span', { className: 'dash-field-label' }, '识别别名（逗号分隔）'),
              el('input', {
                type: 'text',
                className: 'dash-input',
                value: editForm.aliases,
                onInput: (e) => {
                  editForm.aliases = e.target.value;
                },
              }),
            ),
            el(
              'label',
              { className: 'dash-field dash-field-full' },
              el('span', { className: 'dash-field-label' }, '说明'),
              el('input', {
                type: 'text',
                className: 'dash-input',
                value: editForm.description,
                onInput: (e) => {
                  editForm.description = e.target.value;
                },
              }),
            ),
          ),
          warnBannerEl,
          el(
            'div',
            { className: 'brand-editor-footer' },
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm',
                disabled: busy,
                onClick: () => {
                  editingId = null;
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
                onClick: () => void submitEdit(b),
              },
              busy ? '保存中...' : '保存修改',
            ),
          ),
        );
      }

      const aliases = Array.isArray(b.aliases) ? b.aliases : [];
      return el(
        'div',
        { className: `brand-manager-row ${b.status === 'archived' ? 'is-archived' : ''}` },
        el(
          'div',
          { className: 'brand-manager-info' },
          el(
            'div',
            { className: 'brand-manager-title-line' },
            renderBrandBadge(b),
            b.publish_name ? el('span', { className: 'brand-meta-chip is-mono' }, `回写 · ${b.publish_name}`) : null,
          ),
          el(
            'div',
            { className: 'brand-manager-sub-line' },
            el('span', { className: 'brand-stat-pill dash-mono' }, `${b.product_count ?? 0} 款商品`),
            el('span', { className: 'brand-stat-pill dash-mono' }, `${b.doc_count ?? 0} 篇文档`),
            ...aliases.map((al) => el('span', { className: 'brand-alias-chip' }, al)),
            b.description && aliases.length === 0
              ? el('span', { className: 'dash-muted', style: { fontSize: '12px' } }, b.description)
              : null,
          ),
        ),
        el(
          'div',
          { className: 'dash-row-actions' },
          el(
            'button',
            { type: 'button', className: 'dash-btn dash-btn-sm', disabled: busy, onClick: () => startEdit(b) },
            '编辑',
          ),
          el(
            'button',
            { type: 'button', className: 'dash-btn dash-btn-sm', disabled: busy, onClick: () => void toggleArchive(b) },
            b.status === 'archived' ? '启用' : '归档',
          ),
          confirmingDeleteId === b.brand_id
            ? [
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-danger dash-btn-sm',
                    disabled: busy,
                    onClick: () => {
                      confirmingDeleteId = null;
                      void handleDelete(b);
                    },
                  },
                  '确认删除？',
                ),
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-sm',
                    disabled: busy,
                    onClick: () => {
                      confirmingDeleteId = null;
                      draw();
                    },
                  },
                  '取消',
                ),
              ]
            : el(
                'button',
                {
                  type: 'button',
                  className: 'dash-btn dash-btn-danger-soft dash-btn-sm',
                  disabled: busy || !canDelete,
                  title: canDelete ? '彻底删除此品牌' : '有关联商品或知识文档时不可删除，请使用归档',
                  onClick: () => {
                    if (!canDelete || busy) return;
                    confirmingDeleteId = b.brand_id;
                    draw();
                  },
                },
                '删除',
              ),
        ),
      );
    };

    appendChildren(
      dialog,
      el(
        'div',
        { className: 'dash-modal-header' },
        el(
          'div',
          null,
          el('h3', { className: 'dash-modal-heading' }, '品牌管理'),
          el(
            'div',
            { className: 'dash-modal-subtitle' },
            '统一维护品牌名称、识别别名与拼多多 / 淘宝 / 京东三平台统一回写文本，每个品牌自动拥有独立知识库分区。',
          ),
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-modal-close-btn',
            'aria-label': '关闭弹窗',
            disabled: busy,
            onClick: () => closeModal(),
          },
          '×',
        ),
      ),
      el(
        'div',
        { className: 'dash-modal-body' },
        modalNotice ? el('div', { className: `dash-notice ${modalNotice.tone}` }, modalNotice.text) : null,
        el(
          'div',
          { className: 'brand-manager-toolbar' },
          el(
            'button',
            { type: 'button', className: 'dash-btn dash-btn-primary dash-btn-sm', disabled: busy, onClick: startCreate },
            '＋ 新建品牌',
          ),
          el(
            'label',
            { className: 'brand-toggle-pill' },
            el('input', {
              type: 'checkbox',
              checked: showArchived,
              onChange: (e) => {
                showArchived = Boolean(e.target.checked);
                draw();
              },
            }),
            el('span', null, '显示已归档'),
          ),
        ),
        creating && createForm
          ? el(
              'div',
              { className: 'brand-inline-editor' },
              el('div', { className: 'brand-editor-title' }, '新建品牌'),
              el(
                'div',
                { className: 'dash-form-grid' },
                el(
                  'label',
                  { className: 'dash-field' },
                  el('span', { className: 'dash-field-label' }, '品牌名称 *'),
                  el('input', {
                    type: 'text',
                    className: 'dash-input',
                    placeholder: '例如：示例品牌',
                    value: createForm.name,
                    onInput: (e) => {
                      createForm.name = e.target.value;
                    },
                  }),
                ),
                el(
                  'label',
                  { className: 'dash-field' },
                  el('span', { className: 'dash-field-label' }, '三平台统一回写文本'),
                  el('input', {
                    type: 'text',
                    className: 'dash-input',
                    placeholder: '例如：DemoBrand/示例品牌（留空同名称）',
                    value: createForm.publish_name,
                    onInput: (e) => {
                      createForm.publish_name = e.target.value;
                    },
                  }),
                ),
                el(
                  'label',
                  { className: 'dash-field dash-field-full' },
                  el('span', { className: 'dash-field-label' }, '识别别名（逗号分隔，用于识别助手匹配店铺/旧草稿）'),
                  el('input', {
                    type: 'text',
                    className: 'dash-input',
                    placeholder: '例如：DemoBrand, DEMOBRAND, 示例品牌',
                    value: createForm.aliases,
                    onInput: (e) => {
                      createForm.aliases = e.target.value;
                    },
                  }),
                ),
              ),
              el(
                'div',
                { className: 'brand-editor-footer' },
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-sm',
                    disabled: busy,
                    onClick: () => {
                      creating = false;
                      createForm = null;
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
                    onClick: () => void submitCreate(),
                  },
                  busy ? '保存中...' : '确认创建',
                ),
              ),
            )
          : null,
        visible.length > 0
          ? el(
              'div',
              { className: 'brand-manager-sections' },
              el(
                'div',
                { className: 'brand-manager-group' },
                el('div', { className: 'brand-manager-group-label' }, `全部品牌 (${visible.length})`),
                el('div', { className: 'brand-manager-list' }, ...visible.map(renderRow)),
              ),
            )
          : el('div', { className: 'dash-empty' }, '暂无品牌，点击上方「＋ 新建品牌」开始创建。'),
      ),
    );
  }

  draw();
  return backdrop;
}
