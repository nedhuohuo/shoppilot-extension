/**
 * 淘宝/天猫商品详情页悬浮采集条入口（Classic Content Script）
 *
 * 动态导入原生 ES Modules（shadow_bar.js / tb_collector.js / protocol.js / dom_primitives.js），
 * 严禁使用 innerHTML；采集完成后仅提示查看资料库，绝不自动打包或自动跳转。
 */

(async () => {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) return;
  if (window.__PDD_EXT_COLLECTOR_BAR_MOUNTED__) return;
  window.__PDD_EXT_COLLECTOR_BAR_MOUNTED__ = true;

  const [protocolMod, featureGateMod, domMod, shadowBarMod, collectorMod] = await Promise.all([
    import(chrome.runtime.getURL('shared/protocol.js')),
    import(chrome.runtime.getURL('shared/feature_gate.js')),
    import(chrome.runtime.getURL('shared/dom_primitives.js')),
    import(chrome.runtime.getURL('content/shadow_bar.js')),
    import(chrome.runtime.getURL('content/collect/tb_collector.js')),
  ]);

  const { FEATURE_KEYS, MSG } = protocolMod;
  const { ensureContentFeatureOrWait, isRuntimeContextValid, safeSendRuntimeMessage } = featureGateMod;
  const { el } = domMod;
  const { createShadowBar } = shadowBarMod;
  const {
    ASSET_MERGE_MODES,
    COLLECT_STATES,
    DEFAULT_COLLECT_SCOPE,
    createTbCollector,
    extractTbItemId,
    hasAnyCollectScope,
  } = collectorMod;

  const itemId = extractTbItemId(window.location.href);
  if (!itemId) return;

  await ensureContentFeatureOrWait({
    featureKey: FEATURE_KEYS.DATA_CAPTURE,
    hostId: 'pdd-ext-tb-collector-bar',
  });

  const sendMessage = safeSendRuntimeMessage;

  const collectScope = { ...DEFAULT_COLLECT_SCOPE };
  const SCOPE_OPTIONS = [
    { key: 'main', label: '主图' },
    { key: 'sku', label: 'SKU' },
    { key: 'detail', label: '详情' },
    { key: 'video', label: '视频' },
  ];

  function renderScopeGroup(state) {
    return el(
      'div',
      { className: 'sb-check-group', role: 'group', 'aria-label': '采集资源范围' },
      ...SCOPE_OPTIONS.map(({ key, label }) => {
        const cb = el('input', {
          type: 'checkbox',
          checked: Boolean(collectScope[key]),
          onChange: (e) => {
            collectScope[key] = Boolean(e.target.checked);
            render(state);
          },
        });
        return el('label', { className: 'sb-check' }, cb, label);
      }),
    );
  }

  function formatCountsSummary(counts, scope) {
    const parts = [];
    if (scope.main) {
      parts.push(`1:1主图 ${counts.main}`);
      if (counts.main_3x4 > 0) parts.push(`3:4主图 ${counts.main_3x4}`);
    }
    if (scope.sku) parts.push(`SKU ${counts.sku}`);
    if (scope.detail) parts.push(`详情 ${counts.detail}`);
    if (scope.video) parts.push(`视频 ${counts.video}`);
    return parts.join(' · ');
  }

  function renderTargetControls(state) {
    if (!state.dedupe || state.dedupe.status === 'unreachable') {
      return [];
    }
    if (state.dedupe.exists || state.dedupe.collected) {
      const boundLabel = String(
        state.dedupe.title || state.dedupe.core_id || state.coreId || '',
      ).trim();
      return [
        el(
          'span',
          {
            className: 'sb-badge tone-success',
            title: `已一对一绑定至产品文件夹「${boundLabel}」，不允许改绑到其他文件夹`,
          },
          `已绑定：${boundLabel}`,
        ),
      ];
    }

    const folders = Array.isArray(state.manualFolders) ? state.manualFolders : [];
    const selectedId = String(state.selectedTargetCoreId || '');
    const rec = state.recommendedManualMatch || null;
    const recCoreId = String(rec?.coreId || '');
    // 将自动匹配推荐的手工文件夹排到最前面，方便一键确认
    const orderedFolders = recCoreId
      ? [
          ...folders.filter((f) => String(f.core_id || f.id || '') === recCoreId),
          ...folders.filter((f) => String(f.core_id || f.id || '') !== recCoreId),
        ]
      : folders;
    const folderSelect = el(
      'select',
      {
        className: 'sb-select',
        'aria-label': '采集目标文件夹',
        title: '选择采集写入的目标产品文件夹（仅列尚未绑定 TB 链接的手工文件夹；留档区素材始终保留）',
        onChange: (e) => {
          collector.setTargetCoreId(e.target.value);
        },
      },
      el('option', { value: '', selected: selectedId === '' }, '自动新建文件夹'),
      ...orderedFolders.map((folder) => {
        const cid = String(folder.core_id || folder.id || '');
        const labelBase = String(folder.title || cid).trim();
        const modelSuffix = folder.specific_model ? ` (${folder.specific_model})` : '';
        const isRec = Boolean(recCoreId && cid === recCoreId);
        const prefix = isRec ? '[推荐合并] 手工：' : '手工：';
        return el(
          'option',
          { value: cid, selected: selectedId === cid },
          `${prefix}${labelBase}${modelSuffix}`,
        );
      }),
    );
    folderSelect.value = selectedId;

    const controls = [folderSelect];
    if (rec && recCoreId) {
      if (selectedId === recCoreId) {
        controls.push(
          el(
            'span',
            {
              className: 'sb-badge tone-success',
              title: `已自动按${rec.matchReason}选中手工档案「${rec.title}」，采集时将保留原本地留档区素材并补齐 TB 资料`,
            },
            `已匹配：${rec.matchedToken || rec.title}`,
          ),
        );
      } else {
        controls.push(
          el(
            'button',
            {
              type: 'button',
              className: 'sb-btn',
              title: `检测到同型号手工档案「${rec.title}」（${rec.matchReason}），点击切换合并写入避免重复建档`,
              onClick: () => collector.setTargetCoreId(recCoreId),
            },
            `合并手工档案 (${rec.matchedToken || rec.title})`,
          ),
        );
      }
    }
    if (selectedId) {
      const modeVal =
        state.assetMergeMode === ASSET_MERGE_MODES.REPLACE
          ? ASSET_MERGE_MODES.REPLACE
          : ASSET_MERGE_MODES.APPEND;
      const modeSelect = el(
        'select',
        {
          className: 'sb-select',
          style: { maxWidth: '126px' },
          'aria-label': '素材合并模式',
          title: '追加素材：保留目标文件夹已有素材并去重追加；替换勾选分区：仅替换本次勾选分区（不动补充区与留档区）',
          onChange: (e) => {
            collector.setAssetMergeMode(e.target.value);
          },
        },
        el('option', { value: ASSET_MERGE_MODES.APPEND, selected: modeVal === ASSET_MERGE_MODES.APPEND }, '追加素材'),
        el('option', { value: ASSET_MERGE_MODES.REPLACE, selected: modeVal === ASSET_MERGE_MODES.REPLACE }, '替换勾选分区'),
      );
      modeSelect.value = modeVal;
      controls.push(modeSelect);
    }
    return controls;
  }

  function startWithSelectedScope(extra = {}) {
    const cur = collector.getState();
    void collector.startCollect({
      itemId,
      scopes: { ...collectScope },
      targetCoreId: cur.selectedTargetCoreId,
      assetMergeMode: cur.assetMergeMode,
      ...extra,
    });
  }

  const bar = createShadowBar({
    id: 'pdd-ext-tb-collector-bar',
    title: 'TB 商品采集',
    badgeText: '查重中...',
    badgeTone: 'neutral',
    drawerTitle: 'TB 采集明细',
    onOpenSidePanel: openSidePanel,
  });

  function dedupeBadgeFor(dedupe, checking = false) {
    if (checking) return { text: '刷新状态中...', tone: 'neutral' };
    if (!dedupe) return { text: '查重中...', tone: 'neutral' };
    if (dedupe.status === 'unreachable') return { text: '本地服务未连接', tone: 'warn' };
    if (dedupe.exists || dedupe.collected) {
      const rev = dedupe.revision || dedupe.version || 1;
      if (dedupe.changed || dedupe.has_update) {
        return { text: `已入库 v${rev} · 有更新`, tone: 'warn' };
      }
      return { text: `已入库 v${rev} · 无变化`, tone: 'success' };
    }
    return { text: '未采集', tone: 'neutral' };
  }

  function openDashboard(coreId) {
    void sendMessage({
      type: MSG.OPEN_DASHBOARD,
      payload: coreId ? { coreId } : {},
    });
  }

  function openSidePanel() {
    void sendMessage({ type: MSG.OPEN_SIDE_PANEL, payload: {} });
  }

  function render(state) {
    const curItemId = state.itemId || itemId;
    const idChip = el(
      'span',
      {
        className: 'sb-mono sb-muted sb-text-ellipsis',
        style: { flexShrink: '0', whiteSpace: 'nowrap' },
        title: `淘宝商品 ID：${curItemId}`,
      },
      `#${curItemId}`,
    );

    if (state.status === COLLECT_STATES.IDLE) {
      const badge = dedupeBadgeFor(state.dedupe, state.checking);
      bar.setBadge(badge.text, badge.tone);

      const anySelected = hasAnyCollectScope(collectScope);
      const targetingManual = Boolean(!state.dedupe?.exists && state.selectedTargetCoreId);
      const hintText =
        state.dedupe?.status === 'unreachable'
          ? state.dedupe.error || '本地服务未连接，请先启动 ./start.sh 或配置 Token 后点击刷新状态'
          : !anySelected
            ? '请至少勾选一项采集资源（未勾选不采集）'
            : targetingManual
              ? '写入所选文件夹（仅补空项，不自动打包）'
              : '仅入核心库，不自动打包';

      bar.setMidContent(
        idChip,
        ...renderTargetControls(state),
        renderScopeGroup(state),
        el('span', { className: anySelected ? 'sb-muted sb-text-ellipsis' : 'sb-banner-warn sb-text-ellipsis', title: hintText }, hintText),
      );

      const actionButtons = [
        el(
          'button',
          {
            type: 'button',
            className: 'sb-btn sb-btn-primary',
            disabled: Boolean(state.checking) || !anySelected,
            title: anySelected ? '仅采集已勾选的资源类型' : '请至少勾选一项要采集的资源',
            onClick: () => startWithSelectedScope(),
          },
          state.dedupe?.exists
            ? '重新采集检测'
            : targetingManual
              ? '采集并更新文件夹'
              : '开始采集',
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'sb-btn',
            disabled: Boolean(state.checking),
            title: '重新检测本地服务连接与查重状态（不刷新当前网页）',
            onClick: () => void collector.checkDedupe(itemId),
          },
          state.checking ? '刷新中...' : '刷新状态',
        ),
      ];

      if (state.coreId) {
        actionButtons.push(
          el(
            'button',
            {
              type: 'button',
              className: 'sb-btn',
              onClick: () => openDashboard(state.coreId),
            },
            '查看资料库',
          ),
        );
      }

      actionButtons.push(
        el('button', { type: 'button', className: 'sb-btn sb-btn-ghost', onClick: openSidePanel }, '侧边栏'),
      );

      bar.setActions(...actionButtons);
      bar.clearLiveTicker();
      return;
    }

    if (state.status === COLLECT_STATES.PRECHECK) {
      bar.setBadge('门禁检查中', 'primary');
      bar.setLiveTicker(state.stage || '正在检查风控信号与淘宝登录态...', 'primary');
      bar.setMidContent(
        idChip,
        el('span', { className: 'sb-muted sb-text-ellipsis' }, state.stage || '正在检查风控信号与淘宝登录态...'),
      );
      bar.setActions(
        el('button', { type: 'button', className: 'sb-btn sb-btn-ghost', onClick: openSidePanel }, '侧边栏'),
      );
      return;
    }

    if (state.status === COLLECT_STATES.COLLECTING) {
      const pct = Math.max(0, Math.min(100, Number(state.percent) || 0));
      bar.setBadge(`采集中 ${pct}%`, 'primary');

      const activeScope = state.collectScope || collectScope;
      const countsText = formatCountsSummary(state.counts, activeScope);
      bar.setLiveTicker(`采集中 ${pct}% · ${state.stage || '下载中'} · ${countsText}`, 'primary');
      bar.setMidContent(
        idChip,
        el(
          'div',
          { className: 'sb-progress-wrap' },
          el(
            'div',
            { className: 'sb-progress-track' },
            el('div', { className: 'sb-progress-fill', style: { width: `${pct}%` } }),
          ),
          el('span', { className: 'sb-mono' }, `${pct}%`),
          el('span', { className: 'sb-muted sb-text-ellipsis' }, `${state.stage || '下载中'} · ${countsText}`),
        ),
      );

      bar.setActions(
        el(
          'button',
          {
            type: 'button',
            className: 'sb-btn sb-btn-danger',
            onClick: () => void collector.cancelCollect(),
          },
          '取消',
        ),
      );
      return;
    }

    if (state.status === COLLECT_STATES.COMPLETE || state.status === COLLECT_STATES.SKIPPED) {
      const isSkipped = state.status === COLLECT_STATES.SKIPPED;
      bar.setBadge(isSkipped ? '无变化跳过' : '采集完成', 'success');

      const activeScope = state.collectScope || collectScope;
      const anySelected = hasAnyCollectScope(collectScope);
      const summary = isSkipped
        ? state.reason || '内容指纹一致，已跳过重复下载'
        : `${formatCountsSummary(state.counts, activeScope)}（未自动打包）`;
      bar.setLiveTicker(`${isSkipped ? '跳过重复' : '采集完成'} · ${summary}`, 'success');

      bar.setMidContent(
        idChip,
        ...renderTargetControls(state),
        renderScopeGroup(state),
        el('span', { className: 'sb-banner-success sb-text-ellipsis', title: summary }, summary),
      );

      bar.setActions(
        el(
          'button',
          {
            type: 'button',
            className: 'sb-btn sb-btn-primary',
            onClick: () => openDashboard(state.coreId),
          },
          '查看资料库',
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'sb-btn',
            disabled: !anySelected,
            onClick: () => startWithSelectedScope(),
          },
          '重新检测',
        ),
        el('button', { type: 'button', className: 'sb-btn sb-btn-ghost', onClick: openSidePanel }, '侧边栏'),
      );
      return;
    }

    if (state.status === COLLECT_STATES.PARTIAL) {
      const failCount = (state.failed?.length || 0) + (state.missing?.length || 0);
      const anySelected = hasAnyCollectScope(collectScope);
      bar.setBadge('部分完成', 'warn');
      bar.setLiveTicker(`部分完成 · 有 ${failCount || 1} 项缺失/失败，点击查看明细`, 'warn');
      bar.setMidContent(
        idChip,
        renderScopeGroup(state),
        el(
          'span',
          { className: 'sb-banner-warn sb-text-ellipsis' },
          `已入核心库，但有 ${failCount || 1} 项缺失/失败`,
        ),
      );

      const detailItems = [...(state.failed || []), ...(state.missing || [])];
      bar.setDrawerContent(
        el('div', { style: { fontWeight: '600', marginBottom: '6px' } }, '部分缺失 / 下载失败明细：'),
        el(
          'ul',
          { style: { margin: '0', paddingLeft: '18px', color: 'var(--sp-fg-secondary)' } },
          ...(detailItems.length > 0
            ? detailItems.map((line) => el('li', null, line))
            : [el('li', null, state.reason || '个别资源拉取失败')]),
        ),
      );

      bar.setActions(
        el(
          'button',
          {
            type: 'button',
            className: 'sb-btn sb-btn-warn',
            disabled: !anySelected,
            onClick: () => startWithSelectedScope({ retryFailedOnly: true }),
          },
          '重试失败项',
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'sb-btn',
            onClick: () => bar.toggleDrawer(undefined, { userInitiated: true }),
          },
          '查看明细',
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'sb-btn sb-btn-primary',
            onClick: () => openDashboard(state.coreId),
          },
          '查看资料库',
        ),
      );
      return;
    }

    if (state.status === COLLECT_STATES.BLOCKED) {
      bar.setBadge('风控/登录阻断', 'danger');
      bar.setLiveTicker(`阻断 · ${state.reason || '命中风控或登录失效'}`, 'danger');
      bar.setMidContent(
        idChip,
        el(
          'span',
          { className: 'sb-banner-danger sb-text-ellipsis', title: state.reason },
          `${state.reason || '命中风控或登录失效'} · 已立即停止且不落残缺包`,
        ),
      );
      bar.setActions(
        el(
          'button',
          {
            type: 'button',
            className: 'sb-btn sb-btn-danger',
            onClick: () => void collector.resetBlocked(),
          },
          '人工处理后解除',
        ),
        el('button', { type: 'button', className: 'sb-btn sb-btn-ghost', onClick: openSidePanel }, '侧边栏'),
      );
      return;
    }

    // FAILED
    const anySelected = hasAnyCollectScope(collectScope);
    const failReason = state.reason || '采集失败';
    bar.setBadge('采集失败', 'danger');
    bar.setLiveTicker(`采集失败 · ${failReason}`, 'danger');
    bar.setDrawerContent(
      el('div', { style: { fontWeight: '600', marginBottom: '6px', color: 'var(--sp-danger)' } }, '采集失败 / 冲突原因：'),
      el('div', { style: { lineHeight: '1.5', color: 'var(--sp-fg)', wordBreak: 'break-word' } }, failReason),
    );
    bar.setMidContent(
      idChip,
      ...renderTargetControls(state),
      renderScopeGroup(state),
      el('span', { className: 'sb-banner-danger sb-text-ellipsis', title: failReason }, failReason),
    );
    bar.setActions(
      el(
        'button',
        {
          type: 'button',
          className: 'sb-btn sb-btn-primary',
          disabled: !anySelected,
          onClick: () => startWithSelectedScope(),
        },
        '重试',
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'sb-btn',
          onClick: () => bar.toggleDrawer(undefined, { userInitiated: true }),
        },
        '查看明细',
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'sb-btn',
          disabled: Boolean(state.checking),
          onClick: () => void collector.checkDedupe(itemId),
        },
        state.checking ? '刷新中...' : '刷新状态',
      ),
      el('button', { type: 'button', className: 'sb-btn sb-btn-ghost', onClick: openSidePanel }, '侧边栏'),
    );
  }

  const collector = createTbCollector({
    sendMessage,
    onStateChange: render,
  });

  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener((message) => {
        if (message?.type === MSG.COLLECT_JOB_PROGRESS) {
          collector.handleProgressMessage(message);
        } else if (message?.type === MSG.BRIDGE_SETTINGS_CHANGED) {
          const cur = collector.getState();
          if (
            !cur.checking &&
            [
              COLLECT_STATES.IDLE,
              COLLECT_STATES.FAILED,
              COLLECT_STATES.COMPLETE,
              COLLECT_STATES.SKIPPED,
            ].includes(cur.status)
          ) {
            void collector.checkDedupe(itemId);
          }
        } else if (message?.type === MSG.RISK_STATE_CHANGED) {
          const tbBreak = message.breaks?.['tb:collect'] || message.breaks?.tb;
          if (tbBreak?.broken) {
            render({
              ...collector.getState(),
              status: COLLECT_STATES.BLOCKED,
              reason: tbBreak.reason || '全局风控熔断已触发',
            });
          }
        }
      });
    }
  } catch {
    // ignore invalidated context
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !isRuntimeContextValid()) return;
    const cur = collector.getState();
    if (!cur.checking && cur.status === COLLECT_STATES.IDLE && cur.dedupe?.status === 'unreachable') {
      void collector.checkDedupe(itemId);
    }
  });

  await collector.checkDedupe(itemId);
})();
