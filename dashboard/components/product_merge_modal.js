/**
 * 事后合并两个商品档案弹窗（零 innerHTML）。
 *
 * 典型场景：
 * - 先从其他渠道建了手工档案并存了外来视频/图片，后来采 TB 时忘记下拉绑定导致出现两条同型号商品；
 * - 一键将来源档案的素材无损并入目标主档案（默认全部归入目标「本地留档区（不上传）」），
 *   自动迁移已分享直链并清理 Dify 重复旧文档。
 */

import { el } from '../../shared/dom_primitives.js';
import { svgIcon } from '../../shared/icons.js';

function isManualProd(prod) {
  return String(prod?.source_platform || '').trim().toLowerCase() === 'manual';
}

function normalizeModel(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s\-_]+/g, '');
}

/**
 * 为两款商品智能推荐合并方向：若一款为手工新建、另一款为已采集 TB 商品，默认将手工档案并入 TB 主档案。
 */
export function chooseDefaultMergeDirection(prodA, prodB) {
  const idA = String(prodA?.core_id || prodA?.id || '').trim();
  const idB = String(prodB?.core_id || prodB?.id || '').trim();
  if (!idA || !idB) {
    return { sourceCoreId: idA, targetCoreId: idB };
  }
  const aManual = isManualProd(prodA);
  const bManual = isManualProd(prodB);
  if (aManual && !bManual) {
    return { sourceCoreId: idA, targetCoreId: idB };
  }
  if (!aManual && bManual) {
    return { sourceCoreId: idB, targetCoreId: idA };
  }
  const assetsA = Number(prodA?.total_assets ?? prodA?.assets?.length ?? 0);
  const assetsB = Number(prodB?.total_assets ?? prodB?.assets?.length ?? 0);
  if (assetsA < assetsB) {
    return { sourceCoreId: idA, targetCoreId: idB };
  }
  return { sourceCoreId: idB, targetCoreId: idA };
}

/**
 * 候选档案排序：同型号优先、手工新建次之，方便一眼定位重复档案。
 */
export function sortMergeCandidates(allProducts, anchorProduct) {
  const anchorId = String(anchorProduct?.core_id || anchorProduct?.id || '').trim();
  const anchorModel = normalizeModel(anchorProduct?.specific_model || anchorProduct?.model_code);
  const list = (Array.isArray(allProducts) ? allProducts : []).filter(
    (p) => p && String(p.core_id || p.id || '').trim() !== anchorId,
  );
  return [...list].sort((a, b) => {
    const aModel = normalizeModel(a.specific_model || a.model_code);
    const bModel = normalizeModel(b.specific_model || b.model_code);
    const aSame = Boolean(anchorModel && aModel && (aModel === anchorModel || aModel.includes(anchorModel) || anchorModel.includes(aModel)));
    const bSame = Boolean(anchorModel && bModel && (bModel === anchorModel || bModel.includes(anchorModel) || anchorModel.includes(bModel)));
    if (aSame !== bSame) return aSame ? -1 : 1;
    const aManual = isManualProd(a);
    const bManual = isManualProd(b);
    if (aManual !== bManual) return aManual ? -1 : 1;
    return String(a.title || a.core_id || '').localeCompare(String(b.title || b.core_id || ''), 'zh-CN');
  });
}

function formatProductOptionLabel(prod, anchorModelNorm = '') {
  const cid = String(prod?.core_id || prod?.id || '');
  const title = String(prod?.title || cid).trim();
  const model = String(prod?.specific_model || prod?.model_code || '').trim();
  const norm = normalizeModel(model);
  const sameModel = Boolean(
    anchorModelNorm && norm && (norm === anchorModelNorm || norm.includes(anchorModelNorm) || anchorModelNorm.includes(norm)),
  );
  const tag = isManualProd(prod) ? '[手工] ' : '[TB] ';
  const sameTag = sameModel ? '[同型号] ' : '';
  const modelPart = model ? ` (${model})` : '';
  const assetCnt = prod?.total_assets ?? prod?.assets?.length;
  const cntPart = typeof assetCnt === 'number' ? ` · ${assetCnt}素材` : '';
  return `${sameTag}${tag}${title}${modelPart}${cntPart}`;
}

export function renderProductMergeModal({
  modal,
  products = [],
  onUpdate,
  onSwap,
  onConfirm,
  onClose,
} = {}) {
  if (!modal) return null;

  const list = Array.isArray(products) ? products : [];
  const byId = new Map(list.map((p) => [String(p.core_id || p.id || ''), p]));
  const srcProd = byId.get(String(modal.sourceCoreId || '')) || null;
  const tgtProd = byId.get(String(modal.targetCoreId || '')) || null;

  const anchorProd = srcProd || tgtProd;
  const anchorModelNorm = normalizeModel(anchorProd?.specific_model || anchorProd?.model_code);
  const srcCandidates = sortMergeCandidates(list, tgtProd);
  const tgtCandidates = sortMergeCandidates(list, srcProd);

  const srcSelect = el(
    'select',
    {
      className: 'dash-select',
      'aria-label': '来源档案（将被合并移除）',
      disabled: Boolean(modal.merging),
      onChange: (e) => onUpdate?.({ sourceCoreId: e.target.value }),
    },
    el('option', { value: '', selected: !modal.sourceCoreId }, '— 请选择要并出的来源档案 —'),
    ...srcCandidates.map((p) => {
      const cid = String(p.core_id || p.id || '');
      return el(
        'option',
        { value: cid, selected: cid === modal.sourceCoreId },
        formatProductOptionLabel(p, anchorModelNorm),
      );
    }),
  );
  srcSelect.value = modal.sourceCoreId || '';

  const tgtSelect = el(
    'select',
    {
      className: 'dash-select',
      'aria-label': '目标主档案（合并后保留）',
      disabled: Boolean(modal.merging),
      onChange: (e) => onUpdate?.({ targetCoreId: e.target.value }),
    },
    el('option', { value: '', selected: !modal.targetCoreId }, '— 请选择要保留的目标主档案 —'),
    ...tgtCandidates.map((p) => {
      const cid = String(p.core_id || p.id || '');
      return el(
        'option',
        { value: cid, selected: cid === modal.targetCoreId },
        formatProductOptionLabel(p, anchorModelNorm),
      );
    }),
  );
  tgtSelect.value = modal.targetCoreId || '';

  const modeSelect = el(
    'select',
    {
      className: 'dash-select',
      'aria-label': '来源素材归类方式',
      disabled: Boolean(modal.merging),
      onChange: (e) => onUpdate?.({ assetRoleMode: e.target.value }),
    },
    el(
      'option',
      { value: 'all_to_backup', selected: modal.assetRoleMode !== 'keep_roles' },
      '默认推荐：来源素材全部归入目标「本地留档区（不上传）」',
    ),
    el(
      'option',
      { value: 'keep_roles', selected: modal.assetRoleMode === 'keep_roles' },
      '保留来源素材原分区并追加去重（主图/SKU/详情/留档按原区追加）',
    ),
  );
  modeSelect.value = modal.assetRoleMode === 'keep_roles' ? 'keep_roles' : 'all_to_backup';

  const canConfirm =
    !modal.merging &&
    Boolean(modal.sourceCoreId) &&
    Boolean(modal.targetCoreId) &&
    modal.sourceCoreId !== modal.targetCoreId;

  return el(
    'div',
    {
      className: 'dash-modal-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': '合并两个商品档案',
      onClick: (e) => {
        if (e.target === e.currentTarget && !modal.merging) onClose?.();
      },
    },
    el(
      'div',
      { className: 'dash-modal-card', style: { maxWidth: '580px' } },
      el('h2', { className: 'dash-modal-title' }, svgIcon('merge', { size: 16 }), ' 合并两个商品档案'),
      el(
        'div',
        { className: 'dash-muted', style: { marginBottom: '12px', lineHeight: '1.5' } },
        '用于事后将手工新建或重复采集的两条商品合二为一：原件零复制完整保留，不覆盖目标已有发布资料，并自动清理 Dify 重复旧文档。',
      ),
      el(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        el(
          'label',
          { className: 'dash-field' },
          el('span', { className: 'dash-field-label' }, '来源档案（素材移出后，该条商品记录会被移除）'),
          srcSelect,
        ),
        el(
          'div',
          { style: { display: 'flex', justifyContent: 'center' } },
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              disabled: Boolean(modal.merging) || (!modal.sourceCoreId && !modal.targetCoreId),
              onClick: () => onSwap?.(),
            },
            '⇄ 对调来源与目标方向',
          ),
        ),
        el(
          'label',
          { className: 'dash-field' },
          el('span', { className: 'dash-field-label' }, '目标主档案（保留该条商品及其现有主图/SKU/详情）'),
          tgtSelect,
        ),
        el(
          'label',
          { className: 'dash-field' },
          el('span', { className: 'dash-field-label' }, '来源素材归类方式'),
          modeSelect,
        ),
      ),
      el(
        'div',
        {
          className: 'dash-modal-summary',
          style: { marginTop: '12px', fontSize: '12px', lineHeight: '1.6' },
        },
        el('div', null, '• 目标商品已有标题、型号、品牌、SKU 与主图/详情绝不覆盖（仅自动补空项）'),
        el('div', null, '• 来源图片/视频/说明书自动按文件哈希去重，磁盘原件零删除'),
        el('div', null, '• 已生成的公开下载直链自动迁移不断链；Dify 自动删除旧重复文档并同步更新目标文档'),
      ),
      modal.error ? el('div', { className: 'dash-notice err', style: { marginTop: '10px' } }, modal.error) : null,
      el(
        'div',
        { className: 'dash-modal-actions' },
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn',
            disabled: Boolean(modal.merging),
            onClick: () => onClose?.(),
          },
          '取消',
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-primary',
            disabled: !canConfirm,
            onClick: () => onConfirm?.(),
          },
          modal.merging ? '合并中...' : '确认无损合并',
        ),
      ),
    ),
  );
}
