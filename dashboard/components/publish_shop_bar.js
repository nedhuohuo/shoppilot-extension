/**
 * 三平台多店铺发布总览条、店铺切换器、未归属历史数据认领横幅与店铺管理弹窗（零 innerHTML）。
 *
 * 契约边界：
 * - 平台资料包内容按 (core_id, platform) 共享；
 * - 店铺目录绑定、素材映射、上传记录、发布回执与同步状态严格按 (core_id, platform, shop_id) 隔离；
 * - 绝不向后端发送占位 shop_id。
 */

import { appendChildren, clearNode, el } from '../../shared/dom_primitives.js';
import { svgIcon } from '../../shared/icons.js';

/**
 * 拼接携带 coreId 与可选 shopId 查询参数的跳转链接。
 */
export function buildPublishJumpUrl(baseUrl, coreId, shopId = '') {
  const cleanBase = String(baseUrl || '').trim();
  if (!cleanBase) return '';
  const params = [];
  const cleanCoreId = String(coreId || '').trim();
  const cleanShopId = String(shopId || '').trim();
  if (cleanCoreId) params.push(`coreId=${encodeURIComponent(cleanCoreId)}`);
  if (cleanShopId) params.push(`shopId=${encodeURIComponent(cleanShopId)}`);
  if (params.length === 0) return cleanBase;
  const sep = cleanBase.includes('?') ? '&' : '?';
  return `${cleanBase}${sep}${params.join('&')}`;
}

/**
 * 格式化未归属历史数据计数文案（仅输出非零项）。
 */
export function formatLegacyCountsText(legacySummary) {
  if (!legacySummary || typeof legacySummary !== 'object') return '';
  const parts = [];
  const mappings = Number(legacySummary.mappings_count || 0);
  const folders = Number(legacySummary.draft_folders_count || 0);
  const uploads = Number(legacySummary.uploads_count || 0);
  const receipts = Number(legacySummary.receipts_count || 0);
  if (mappings > 0) parts.push(`素材映射 ${mappings} 条`);
  if (folders > 0) parts.push(`历史目录 ${folders} 个`);
  if (uploads > 0) parts.push(`上传记录 ${uploads} 条`);
  if (receipts > 0) parts.push(`发布回执 ${receipts} 条`);
  return parts.join('、');
}

/**
 * 计算单店铺卡片的素材就绪文案（严格基于已加载映射或服务端字段，绝不伪造）。
 */
export function findShopReadinessText(
  shop,
  { activeShopId = '', activeMappedCount = null, cachedMappedCount = null, totalMaterials = 0, shopSync = null } = {},
) {
  const sid = String(shop?.shop_id || '');
  const total = Math.max(0, Number(totalMaterials || 0));
  if (sid && sid === activeShopId && typeof activeMappedCount === 'number') {
    return `已传 ${activeMappedCount}/${total}`;
  }
  if (typeof cachedMappedCount === 'number') {
    return `已传 ${cachedMappedCount}/${total}`;
  }
  if (typeof shopSync?.mapped_count === 'number') {
    return `已传 ${shopSync.mapped_count}/${total}`;
  }
  if (shopSync?.has_uploaded) {
    const cnt = Number(shopSync.upload_count || 0);
    return cnt > 0 ? `已上传 ${cnt} 次` : '已上传';
  }
  return `已传 0/${total}`;
}

/**
 * 渲染未归属历史数据认领横幅（仅当 legacySummary.has_legacy 为真时返回节点）。
 */
function buildLegacyClaimBanner({
  platformLabel,
  legacySummary,
  shops,
  activeShopId,
  claimingLegacy,
  onClaimLegacy,
  onOpenShopManager,
}) {
  if (!legacySummary || !legacySummary.has_legacy) return null;

  const countsText = formatLegacyCountsText(legacySummary);
  const summaryMsg = countsText
    ? `检测到 ${platformLabel} 存在未归属店铺的历史数据（${countsText}），归属到具体店铺后可恢复历史映射与记录并隔离新店铺。`
    : `检测到 ${platformLabel} 存在未归属店铺的历史数据，请将其归属到指定发布店铺。`;

  if (!Array.isArray(shops) || shops.length === 0) {
    return el(
      'div',
      { className: 'publish-legacy-banner', dataset: { banner: 'legacy_claim' } },
      el(
        'div',
        { className: 'publish-legacy-left' },
        svgIcon('alert', { size: 15, className: 'publish-legacy-icon' }),
        el('span', { className: 'publish-legacy-text' }, summaryMsg),
      ),
      el(
        'div',
        { className: 'publish-legacy-actions' },
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm dash-btn-primary',
            dataset: { action: 'legacy_create_shop' },
            onClick: () => onOpenShopManager?.(),
          },
          '先新建店铺',
        ),
      ),
    );
  }

  let selectedTargetId = shops.some((s) => s.shop_id === activeShopId)
    ? activeShopId
    : shops[0].shop_id;

  const targetSelect = el(
    'select',
    {
      className: 'dash-select publish-legacy-select',
      'aria-label': '选择历史数据归属的目标店铺',
      disabled: Boolean(claimingLegacy),
      dataset: { field: 'legacy_target_shop' },
      onChange: (e) => {
        selectedTargetId = String(e.target.value || '').trim();
      },
    },
    ...shops.map((s) =>
      el('option', { value: s.shop_id, selected: s.shop_id === selectedTargetId }, s.shop_name),
    ),
  );
  targetSelect.value = selectedTargetId;

  return el(
    'div',
    { className: 'publish-legacy-banner', dataset: { banner: 'legacy_claim' } },
    el(
      'div',
      { className: 'publish-legacy-left' },
      svgIcon('alert', { size: 15, className: 'publish-legacy-icon' }),
      el('span', { className: 'publish-legacy-text' }, summaryMsg),
    ),
    el(
      'div',
      { className: 'publish-legacy-actions' },
      targetSelect,
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-sm dash-btn-primary',
          disabled: Boolean(claimingLegacy) || !selectedTargetId,
          dataset: { action: 'claim_legacy' },
          onClick: () => {
            if (!selectedTargetId || claimingLegacy) return;
            onClaimLegacy?.(selectedTargetId);
          },
        },
        claimingLegacy ? '归属中...' : '归属到指定店铺',
      ),
    ),
  );
}

/**
 * 构建单个发布店铺的状态切换卡片（含锁定目录、素材就绪度、同步状态徽标与直跳按钮）。
 */
function buildPublishShopCard({
  shop,
  platform,
  platformInfo,
  coreId,
  binding,
  shopSync,
  isActive,
  readinessText,
  tbHasVideo,
  onSelectShop,
  onOpenExternalUrl,
}) {
  const isTb = platform === 'tb';
  const folderName = String(binding?.folder_name || shopSync?.folder_name || '').trim();
  const videoFolderName = isTb
    ? String(binding?.video_folder_name || shopSync?.video_folder_name || '').trim()
    : '';
  const isStale = Boolean(shopSync?.needs_update);
  const hasUploaded = Boolean(shopSync?.has_uploaded);
  const badgeCls = isStale ? 'tag-sync-alert' : (hasUploaded ? 'tag-ok' : 'tag-neutral');
  const badgeText = isStale ? '待更新' : (hasUploaded ? '已同步' : '未上传');
  const badgeTitle = String(shopSync?.summary_text || '').trim() || badgeText;

  const jumpBtns = [];
  if (isTb && platformInfo?.videoSpace) {
    jumpBtns.push(
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-sm publish-shop-jump-btn',
          title: `为「${shop.shop_name}」打开千牛图片空间`,
          dataset: { action: 'shop_jump_material', shopId: shop.shop_id },
          onClick: (e) => {
            e?.stopPropagation?.();
            onOpenExternalUrl?.(buildPublishJumpUrl(platformInfo.materialSpace, coreId, shop.shop_id));
          },
        },
        '图片空间',
      ),
    );
    jumpBtns.push(
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-sm publish-shop-jump-btn',
          disabled: !tbHasVideo,
          title: tbHasVideo
            ? `为「${shop.shop_name}」打开千牛视频空间`
            : '当前商品暂无视频素材',
          dataset: { action: 'shop_jump_video', shopId: shop.shop_id },
          onClick: (e) => {
            e?.stopPropagation?.();
            if (!tbHasVideo) return;
            onOpenExternalUrl?.(buildPublishJumpUrl(platformInfo.videoSpace, coreId, shop.shop_id));
          },
        },
        '视频空间',
      ),
    );
  } else if (platformInfo?.materialSpace) {
    jumpBtns.push(
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-sm publish-shop-jump-btn',
          title: `为「${shop.shop_name}」打开 ${platformInfo.label} 素材空间`,
          dataset: { action: 'shop_jump_material', shopId: shop.shop_id },
          onClick: (e) => {
            e?.stopPropagation?.();
            onOpenExternalUrl?.(buildPublishJumpUrl(platformInfo.materialSpace, coreId, shop.shop_id));
          },
        },
        '素材空间',
      ),
    );
  }

  if (platformInfo?.publish) {
    jumpBtns.push(
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-sm publish-shop-jump-btn',
          title: `为「${shop.shop_name}」打开 ${platformInfo.label} 发布页（${platformInfo.endpointNote || '仅保存草稿'}）`,
          dataset: { action: 'shop_jump_publish', shopId: shop.shop_id },
          onClick: (e) => {
            e?.stopPropagation?.();
            onOpenExternalUrl?.(buildPublishJumpUrl(platformInfo.publish, coreId, shop.shop_id));
          },
        },
        '发布页',
      ),
    );
  }

  return el(
    'div',
    {
      className: `publish-shop-card${isActive ? ' is-active' : ''}${isStale ? ' is-stale' : ''}`,
      role: 'button',
      tabindex: '0',
      'aria-pressed': isActive ? 'true' : 'false',
      dataset: { shopCard: shop.shop_id },
      onClick: () => onSelectShop?.(shop.shop_id),
      onKeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault?.();
          onSelectShop?.(shop.shop_id);
        }
      },
    },
    el(
      'div',
      { className: 'publish-shop-card-head' },
      el(
        'div',
        { className: 'publish-shop-card-title-wrap' },
        el('span', { className: 'publish-shop-card-name', title: shop.shop_name }, shop.shop_name),
        shop.platform_shop_id
          ? el('span', { className: 'publish-shop-card-id dash-mono' }, `#${shop.platform_shop_id}`)
          : null,
      ),
      el('span', { className: `dash-tag ${badgeCls}`, title: badgeTitle, dataset: { shopBadge: shop.shop_id } }, badgeText),
    ),
    el(
      'div',
      { className: 'publish-shop-card-meta' },
      isTb
        ? el(
            'span',
            {
              className: 'publish-shop-meta-chip dash-mono',
              title: folderName ? `图片空间目录：${folderName}` : '尚未锁定图片空间目录',
            },
            `图: ${folderName || '未锁定'}`,
          )
        : el(
            'span',
            {
              className: 'publish-shop-meta-chip dash-mono',
              title: folderName ? `锁定素材目录：${folderName}` : '尚未锁定素材目录',
            },
            `目录: ${folderName || '未锁定'}`,
          ),
      isTb
        ? el(
            'span',
            {
              className: 'publish-shop-meta-chip dash-mono',
              title: videoFolderName ? `视频空间目录：${videoFolderName}` : '尚未锁定视频空间目录',
            },
            `视: ${videoFolderName || (tbHasVideo ? '未锁定' : '无')}`,
          )
        : null,
      el('span', { className: 'publish-shop-meta-chip dash-mono', dataset: { shopReadiness: shop.shop_id } }, readinessText),
    ),
    el('div', { className: 'publish-shop-card-actions' }, ...jumpBtns),
  );
}

/**
 * 渲染单平台下的多店铺发布总览条与店铺切换器（含历史数据认领横幅）。
 */
export function renderPublishShopBar({
  platform,
  platformInfo,
  coreId,
  shops = [],
  promoCandidates = [],
  legacySummary = null,
  shopBindings = [],
  syncShops = [],
  activeShopId = '',
  activeMappedCount = null,
  mappedCountByShopId = null,
  totalMaterials = 0,
  tbHasVideo = false,
  claimingLegacy = false,
  onSelectShop = null,
  onOpenExternalUrl = null,
  onOpenShopManager = null,
  onClaimLegacy = null,
} = {}) {
  const shopList = Array.isArray(shops) ? shops : [];
  const candidates = Array.isArray(promoCandidates) ? promoCandidates : [];
  const bindingByShop = new Map();
  for (const b of Array.isArray(shopBindings) ? shopBindings : []) {
    if (b?.shop_id) bindingByShop.set(String(b.shop_id), b);
  }
  const syncByShop = new Map();
  for (const s of Array.isArray(syncShops) ? syncShops : []) {
    if (s?.shop_id) syncByShop.set(String(s.shop_id), s);
  }

  const platformLabel = platformInfo?.label || platform;
  const legacyBanner = buildLegacyClaimBanner({
    platformLabel,
    legacySummary,
    shops: shopList,
    activeShopId,
    claimingLegacy,
    onClaimLegacy,
    onOpenShopManager,
  });

  const bodyNode =
    shopList.length === 0
      ? el(
          'div',
          { className: 'publish-shop-empty' },
          el(
            'span',
            { className: 'dash-muted' },
            `当前 ${platformLabel} 尚未配置发布店铺。同一资料包可发布至多个店铺，请先新建或从推广与利润一键导入店铺。`,
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm dash-btn-primary',
              dataset: { action: 'empty_open_shop_manager' },
              onClick: () => onOpenShopManager?.(),
            },
            candidates.length > 0 ? `新建 / 导入店铺（${candidates.length} 可导入）` : '+ 新建发布店铺',
          ),
        )
      : el(
          'div',
          { className: 'publish-shop-cards' },
          ...shopList.map((shop) => {
            const sid = String(shop.shop_id || '');
            const shopSync = syncByShop.get(sid) || null;
            const cachedMapped =
              mappedCountByShopId && typeof mappedCountByShopId[sid] === 'number'
                ? mappedCountByShopId[sid]
                : null;
            const readinessText = findShopReadinessText(shop, {
              activeShopId,
              activeMappedCount,
              cachedMappedCount: cachedMapped,
              totalMaterials,
              shopSync,
            });
            return buildPublishShopCard({
              shop,
              platform,
              platformInfo,
              coreId,
              binding: bindingByShop.get(sid) || null,
              shopSync,
              isActive: sid === activeShopId,
              readinessText,
              tbHasVideo,
              onSelectShop,
              onOpenExternalUrl,
            });
          }),
        );

  return el(
    'section',
    { className: 'publish-shop-strip', dataset: { component: 'publish_shop_bar', platform } },
    legacyBanner,
    el(
      'div',
      { className: 'publish-shop-strip-head' },
      el(
        'div',
        { className: 'publish-shop-strip-title-wrap' },
        el('span', { className: 'publish-shop-strip-title' }, `${platformLabel} 发布店铺`),
        el('span', { className: 'dash-tag dash-mono' }, `${shopList.length} 店`),
        el(
          'span',
          { className: 'dash-muted publish-shop-strip-hint' },
          '上方资料包共用；下方目录、素材映射、上传记录与待更新状态按所选店铺独立隔离',
        ),
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-sm',
          dataset: { action: 'open_shop_manager' },
          onClick: () => onOpenShopManager?.(),
        },
        candidates.length > 0 ? `店铺管理（+${candidates.length} 可导入）` : '店铺管理',
      ),
    ),
    bodyNode,
  );
}

/**
 * 构建店铺管理弹窗中的「推广与利润候选一键导入」区块。
 */
function buildPromoCandidatesSection({ candidates, busy, onImportCandidate }) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  return el(
    'div',
    { className: 'publish-shop-mgr-section', dataset: { section: 'promo_candidates' } },
    el('h3', { className: 'publish-shop-mgr-heading' }, `从「推广与利润」一键复用已有店铺 (${candidates.length})`),
    el(
      'div',
      { className: 'publish-shop-mgr-list' },
      ...candidates.map((cand) =>
        el(
          'div',
          { className: 'publish-shop-mgr-row is-candidate' },
          el(
            'div',
            { className: 'publish-shop-mgr-info' },
            el('strong', null, cand.shop_name || cand.shop_key),
            cand.shop_id
              ? el('span', { className: 'dash-tag dash-mono' }, `平台 ID: ${cand.shop_id}`)
              : null,
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm dash-btn-primary',
              disabled: busy,
              dataset: { action: 'import_promo_candidate', shopKey: cand.shop_key || cand.shop_name },
              onClick: () => onImportCandidate(cand),
            },
            '一键导入',
          ),
        ),
      ),
    ),
  );
}

/**
 * 构建店铺管理弹窗中的单个已注册店铺行（支持只读 / 改名 / 无损合并）。
 */
function buildManagedShopRow({
  shop,
  allShops,
  busy,
  editingId,
  editState,
  mergingId,
  mergeTargetId,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onStartMerge,
  onChangeMergeTarget,
  onCancelMerge,
  onConfirmMerge,
}) {
  const sid = String(shop.shop_id || '');
  const isEditing = editingId === sid;
  const isMerging = mergingId === sid;
  const mergeTargets = allShops.filter((s) => String(s.shop_id || '') !== sid);

  if (isEditing) {
    return el(
      'div',
      { className: 'publish-shop-mgr-row is-editing', dataset: { shopRow: sid } },
      el(
        'div',
        { className: 'publish-shop-mgr-edit-fields' },
        el('input', {
          type: 'text',
          className: 'dash-input dash-input-sm',
          placeholder: '店铺名称（必填）',
          value: editState.shop_name,
          disabled: busy,
          dataset: { field: 'edit_shop_name' },
          onInput: (e) => {
            editState.shop_name = e.target.value;
          },
        }),
        el('input', {
          type: 'text',
          className: 'dash-input dash-input-sm dash-mono',
          placeholder: '平台店铺 ID（选填）',
          value: editState.platform_shop_id,
          disabled: busy,
          dataset: { field: 'edit_platform_shop_id' },
          onInput: (e) => {
            editState.platform_shop_id = e.target.value;
          },
        }),
      ),
      el(
        'div',
        { className: 'publish-shop-mgr-row-actions' },
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm dash-btn-primary',
            disabled: busy,
            dataset: { action: 'save_edit_shop', shopId: sid },
            onClick: () => onSaveEdit(sid),
          },
          '保存',
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm',
            disabled: busy,
            onClick: () => onCancelEdit(),
          },
          '取消',
        ),
      ),
    );
  }

  if (isMerging && mergeTargets.length > 0) {
    const sel = el(
      'select',
      {
        className: 'dash-select publish-shop-merge-select',
        disabled: busy,
        'aria-label': `选择将 ${shop.shop_name} 合并到的目标店铺`,
        dataset: { field: 'merge_target_shop' },
        onChange: (e) => onChangeMergeTarget(e.target.value),
      },
      ...mergeTargets.map((t) =>
        el('option', { value: t.shop_id, selected: t.shop_id === mergeTargetId }, t.shop_name),
      ),
    );
    sel.value = mergeTargetId;

    return el(
      'div',
      { className: 'publish-shop-mgr-row is-merging', dataset: { shopRow: sid } },
      el(
        'div',
        { className: 'publish-shop-mgr-merge-body' },
        el(
          'div',
          { className: 'publish-shop-mgr-info' },
          el('strong', null, `合并「${shop.shop_name}」到：`),
          sel,
        ),
        el(
          'div',
          { className: 'dash-muted', style: { fontSize: '12px' } },
          '该店铺的目录绑定、素材映射、上传记录与发布回执将无损迁移至目标店铺，原重复店铺条目随后移除。',
        ),
      ),
      el(
        'div',
        { className: 'publish-shop-mgr-row-actions' },
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm dash-btn-danger',
            disabled: busy || !mergeTargetId,
            dataset: { action: 'confirm_merge_shop', shopId: sid },
            onClick: () => onConfirmMerge(sid, mergeTargetId),
          },
          '确认合并',
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-sm',
            disabled: busy,
            onClick: () => onCancelMerge(),
          },
          '取消',
        ),
      ),
    );
  }

  return el(
    'div',
    { className: 'publish-shop-mgr-row', dataset: { shopRow: sid } },
    el(
      'div',
      { className: 'publish-shop-mgr-info' },
      el('strong', null, shop.shop_name),
      shop.platform_shop_id
        ? el('span', { className: 'dash-tag dash-mono' }, `ID: ${shop.platform_shop_id}`)
        : null,
      el('span', { className: 'dash-muted dash-mono', style: { fontSize: '12px' } }, sid),
    ),
    el(
      'div',
      { className: 'publish-shop-mgr-row-actions' },
      el(
        'button',
        {
          type: 'button',
          className: 'dash-btn dash-btn-sm',
          disabled: busy,
          dataset: { action: 'start_edit_shop', shopId: sid },
          onClick: () => onStartEdit(shop),
        },
        '改名',
      ),
      mergeTargets.length > 0
        ? el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              disabled: busy,
              dataset: { action: 'start_merge_shop', shopId: sid },
              onClick: () => onStartMerge(shop, mergeTargets[0].shop_id),
            },
            '合并',
          )
        : null,
    ),
  );
}

/**
 * 渲染发布店铺管理弹窗（新建 / 一键导入推广店铺 / 改名 / 无损合并）。
 */
export function renderPublishShopManagerModal({
  platform,
  platformLabel = '',
  shops = [],
  promoCandidates = [],
  onCreateShop = null,
  onUpdateShop = null,
  onMergeShops = null,
  onClose = null,
} = {}) {
  const state = {
    shops: Array.isArray(shops) ? [...shops] : [],
    candidates: Array.isArray(promoCandidates) ? [...promoCandidates] : [],
    createName: '',
    createPlatformShopId: '',
    editingId: '',
    editState: { shop_name: '', platform_shop_id: '' },
    mergingId: '',
    mergeTargetId: '',
    busy: false,
    notice: null,
    escBound: false,
  };

  const backdrop = el('div', {
    className: 'dash-modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': `${platformLabel || platform} 发布店铺管理`,
    dataset: { modal: 'publish-shop-manager', busy: 'false' },
    onClick: (e) => {
      if (e.target === backdrop && !state.busy) closeModal();
    },
  });
  const dialog = el('div', { className: 'dash-modal dash-modal-wide publish-shop-mgr-modal' });
  backdrop.append(dialog);

  const handleKeydown = (e) => {
    if (backdrop.isConnected === false) {
      unbindEscape();
      return;
    }
    if (e?.key === 'Escape' && !state.busy) {
      e.preventDefault?.();
      e.stopImmediatePropagation?.();
      closeModal();
    }
  };

  const unbindEscape = () => {
    if (!state.escBound || typeof window === 'undefined' || typeof window.removeEventListener !== 'function') return;
    window.removeEventListener('keydown', handleKeydown);
    state.escBound = false;
  };

  const closeModal = () => {
    if (state.busy) return;
    unbindEscape();
    onClose?.();
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('keydown', handleKeydown);
    state.escBound = true;
  }

  const syncFromCallbackResult = (result) => {
    if (result && Array.isArray(result.shops)) {
      state.shops = [...result.shops];
    }
    if (result && Array.isArray(result.promo_candidates)) {
      state.candidates = [...result.promo_candidates];
    }
  };

  const handleCreate = async (shopName, platformShopId, sourceLabel = '') => {
    const cleanName = String(shopName || '').trim();
    const cleanPid = String(platformShopId || '').trim();
    if (!cleanName) {
      state.notice = { tone: 'err', text: '请输入发布店铺名称' };
      draw();
      return;
    }
    state.busy = true;
    backdrop.dataset.busy = 'true';
    state.notice = null;
    draw();
    try {
      const payload = {
        platform,
        shop_name: cleanName,
        ...(cleanPid ? { platform_shop_id: cleanPid } : {}),
      };
      const res = await onCreateShop?.(payload);
      syncFromCallbackResult(res);
      if (res?.shop?.shop_id && !state.shops.some((s) => s.shop_id === res.shop.shop_id)) {
        state.shops = [...state.shops, res.shop];
      } else if (res?.shop_id && !state.shops.some((s) => s.shop_id === res.shop_id)) {
        state.shops = [...state.shops, res];
      }
      if (!sourceLabel) {
        state.createName = '';
        state.createPlatformShopId = '';
      } else {
        state.candidates = state.candidates.filter(
          (c) => String(c.shop_name || '').trim() !== cleanName,
        );
      }
      state.notice = {
        tone: 'ok',
        text: sourceLabel ? `已从推广与利润导入店铺「${cleanName}」` : `已新建发布店铺「${cleanName}」`,
      };
    } catch (err) {
      state.notice = { tone: 'err', text: `保存店铺失败：${err?.message || err}` };
    } finally {
      state.busy = false;
      backdrop.dataset.busy = 'false';
      draw();
    }
  };

  const handleSaveEdit = async (shopId) => {
    const cleanName = String(state.editState.shop_name || '').trim();
    const cleanPid = String(state.editState.platform_shop_id || '').trim();
    if (!cleanName) {
      state.notice = { tone: 'err', text: '店铺名称不能为空' };
      draw();
      return;
    }
    state.busy = true;
    backdrop.dataset.busy = 'true';
    state.notice = null;
    draw();
    try {
      const payload = {
        shop_id: shopId,
        shop_name: cleanName,
        ...(cleanPid ? { platform_shop_id: cleanPid } : {}),
      };
      const res = await onUpdateShop?.(payload);
      syncFromCallbackResult(res);
      state.shops = state.shops.map((s) =>
        s.shop_id === shopId
          ? { ...s, shop_name: cleanName, platform_shop_id: cleanPid || s.platform_shop_id || '' }
          : s,
      );
      state.editingId = '';
      state.notice = { tone: 'ok', text: `已更新店铺名称为「${cleanName}」` };
    } catch (err) {
      state.notice = { tone: 'err', text: `改名失败：${err?.message || err}` };
    } finally {
      state.busy = false;
      backdrop.dataset.busy = 'false';
      draw();
    }
  };

  const handleConfirmMerge = async (sourceShopId, targetShopId) => {
    if (!sourceShopId || !targetShopId || sourceShopId === targetShopId) return;
    state.busy = true;
    backdrop.dataset.busy = 'true';
    state.notice = null;
    draw();
    try {
      const res = await onMergeShops?.({
        source_shop_id: sourceShopId,
        target_shop_id: targetShopId,
      });
      syncFromCallbackResult(res);
      state.shops = state.shops.filter((s) => s.shop_id !== sourceShopId);
      state.mergingId = '';
      state.mergeTargetId = '';
      state.notice = { tone: 'ok', text: '已完成店铺无损合并，相关目录绑定与素材映射已迁移至目标店铺' };
    } catch (err) {
      state.notice = { tone: 'err', text: `合并失败：${err?.message || err}` };
    } finally {
      state.busy = false;
      backdrop.dataset.busy = 'false';
      draw();
    }
  };

  const draw = () => {
    clearNode(dialog);
    appendChildren(
      dialog,
      el(
        'div',
        { className: 'dash-modal-header' },
        el(
          'div',
          null,
          el('h2', { className: 'dash-modal-heading' }, `${platformLabel || platform} 发布店铺管理`),
          el(
            'div',
            { className: 'dash-modal-subtitle' },
            '管理当前平台的多个发布店铺，可新建、一键复用推广店铺、改名或无损合并重复店铺。',
          ),
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'dash-modal-close-btn',
            'aria-label': '关闭店铺管理弹窗',
            disabled: state.busy,
            onClick: closeModal,
          },
          '×',
        ),
      ),
      el(
        'div',
        { className: 'dash-modal-body publish-shop-mgr-body' },
        state.notice
          ? el('div', { className: `dash-notice ${state.notice.tone || ''}` }, state.notice.text)
          : null,
        el(
          'div',
          { className: 'publish-shop-mgr-section', dataset: { section: 'create_shop' } },
          el('h3', { className: 'publish-shop-mgr-heading' }, '新建发布店铺'),
          el(
            'div',
            { className: 'publish-shop-mgr-create-row' },
            el('input', {
              type: 'text',
              className: 'dash-input dash-input-sm',
              placeholder: '店铺名称（如：示例品牌拼多多旗舰店）',
              value: state.createName,
              disabled: state.busy,
              dataset: { field: 'create_shop_name' },
              onInput: (e) => {
                state.createName = e.target.value;
              },
            }),
            el('input', {
              type: 'text',
              className: 'dash-input dash-input-sm dash-mono',
              placeholder: '平台店铺 ID（选填）',
              value: state.createPlatformShopId,
              disabled: state.busy,
              dataset: { field: 'create_platform_shop_id' },
              onInput: (e) => {
                state.createPlatformShopId = e.target.value;
              },
            }),
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm dash-btn-primary',
                disabled: state.busy,
                dataset: { action: 'create_shop_submit' },
                onClick: () => void handleCreate(state.createName, state.createPlatformShopId),
              },
              state.busy ? '处理中...' : '新建店铺',
            ),
          ),
        ),
        buildPromoCandidatesSection({
          candidates: state.candidates,
          busy: state.busy,
          onImportCandidate: (cand) =>
            void handleCreate(cand.shop_name || cand.shop_key, cand.shop_id || '', 'promo'),
        }),
        el(
          'div',
          { className: 'publish-shop-mgr-section', dataset: { section: 'registered_shops' } },
          el('h3', { className: 'publish-shop-mgr-heading' }, `已注册发布店铺 (${state.shops.length})`),
          state.shops.length === 0
            ? el('div', { className: 'dash-muted', style: { fontSize: '12px' } }, '暂无已注册发布店铺，请在上方新建或一键导入。')
            : el(
                'div',
                { className: 'publish-shop-mgr-list' },
                ...state.shops.map((shop) =>
                  buildManagedShopRow({
                    shop,
                    allShops: state.shops,
                    busy: state.busy,
                    editingId: state.editingId,
                    editState: state.editState,
                    mergingId: state.mergingId,
                    mergeTargetId: state.mergeTargetId,
                    onStartEdit: (target) => {
                      state.mergingId = '';
                      state.editingId = String(target.shop_id || '');
                      state.editState = {
                        shop_name: String(target.shop_name || ''),
                        platform_shop_id: String(target.platform_shop_id || ''),
                      };
                      draw();
                    },
                    onCancelEdit: () => {
                      state.editingId = '';
                      draw();
                    },
                    onSaveEdit: (sid) => void handleSaveEdit(sid),
                    onStartMerge: (target, defaultTargetId) => {
                      state.editingId = '';
                      state.mergingId = String(target.shop_id || '');
                      state.mergeTargetId = String(defaultTargetId || '');
                      draw();
                    },
                    onChangeMergeTarget: (nextTargetId) => {
                      state.mergeTargetId = String(nextTargetId || '');
                    },
                    onCancelMerge: () => {
                      state.mergingId = '';
                      state.mergeTargetId = '';
                      draw();
                    },
                    onConfirmMerge: (srcId, tgtId) => void handleConfirmMerge(srcId, tgtId),
                  }),
                ),
              ),
        ),
      ),
      el(
        'div',
        { className: 'dash-modal-footer' },
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn',
            disabled: state.busy,
            onClick: closeModal,
          },
          '完成',
        ),
      ),
    );
  };

  draw();
  return backdrop;
}
