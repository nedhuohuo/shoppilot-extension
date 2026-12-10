/**
 * 订单 / 售后报表页悬浮采集条入口（Classic Content Script，动态导入 ES Modules）。
 *
 * 半自动与安全边界：
 * - 仅在 manifest.json 精确匹配的订单 / 售后路径挂载，绝不与发布页 / 素材空间冲突；
 * - 插件只提示「已有什么 / 建议导出什么日期 / 操作步骤」，由用户在平台手工导出后拖入试算并人工确认入库；
 * - 严禁使用 innerHTML；严禁接触本地配对令牌（所有网络请求经 SW 代理）；
 * - 被动风控哨兵命中滑块 / 验证码 / 登录失效 / 429 / 403 立即熔断暂停，绝不自动刷新或重试。
 */

(async () => {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) return;
  if (window.top !== window) return;
  if (window.__PDD_EXT_SOURCE_BAR_MOUNTED__) return;
  window.__PDD_EXT_SOURCE_BAR_MOUNTED__ = true;

  try {
  const load = (p) => import(chrome.runtime.getURL(p));
  const [protocolMod, domMod, shadowBarMod, sentinelMod, registryMod, specsMod, scopeMod, shopMod] =
    await Promise.all([
      load('shared/protocol.js'),
      load('shared/dom_primitives.js'),
      load('content/shadow_bar.js'),
      load('content/risk_sentinel.js'),
      load('shared/datasources/registry.js'),
      load('shared/promo/page_specs.js'),
      load('shared/promo/scope_view.js'),
      load('content/promo/shop_context.js'),
    ]);

  const { MSG } = protocolMod;
  const { el } = domMod;
  const { createShadowBar } = shadowBarMod;
  const { startRiskSentinel } = sentinelMod;
  const {
    DATASOURCE_RISK_SHOP_KEY,
    checkFilenameHint,
    computeDefaultCoverageRange,
    matchDatasourceByUrl,
  } = registryMod;
  const { computeFlowState } = specsMod;
  const { buildDatasetStatusView, formatRange, summarizeActionPlan } = scopeMod;
  const {
    detectShopFromDom,
    findSplitShopWarning,
    findTargetHintShop,
    hasShopIdentity,
    matchesShopIdentity,
    parseTargetHint,
    resolveShopContext,
    shopStorageKey,
  } = shopMod;

  let source = matchDatasourceByUrl(window.location.href);
  if (!source || source.importer !== 'finance') {
    window.__PDD_EXT_SOURCE_BAR_MOUNTED__ = false;
    return;
  }

  const {
    ensureContentFeatureOrWait,
    isRuntimeContextValid,
    safeSendRuntimeMessage,
  } = await load('shared/feature_gate.js');
  const featureGate = await ensureContentFeatureOrWait({
    featureKey: protocolMod.FEATURE_KEYS.DATA_ANALYTICS,
    hostId: 'pdd-ext-source-bar',
  });

  // 等待登录/功能开关放行期间，用户可能已在 SPA 内切离订单/售后路由，挂载前重新校验当前 URL
  let lastHref = window.location.href;
  source = matchDatasourceByUrl(lastHref);
  if (!source || source.importer !== 'finance') {
    featureGate?.destroy?.();
    window.__PDD_EXT_SOURCE_BAR_MOUNTED__ = false;
    return;
  }

  const PLATFORM_LABELS = { pdd: '拼多多', tb: '淘宝/天猫' };

  const sendMessage = safeSendRuntimeMessage;

  const storageGet = (keys) =>
    new Promise((resolve) => {
      try {
        chrome.storage.local.get(keys, (res) => resolve(res || {}));
      } catch {
        resolve({});
      }
    });

  const storageSet = (obj) => {
    try {
      chrome.storage.local.set(obj);
    } catch {
      // ignore
    }
  };

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(new Error('读取本地报表文件失败'));
      reader.readAsDataURL(file);
    });
  }

  const stored = await storageGet([shopStorageKey(source.platform), 'datasourceTargetHint']);
  const initialTargetHint = parseTargetHint(stored.datasourceTargetHint, source.id);
  const initialHintShop = findTargetHintShop(initialTargetHint, []);
  const initialOverride = initialHintShop
    ? { shop_name: initialHintShop.shop_name, shop_id: initialHintShop.shop_id }
    : stored[shopStorageKey(source.platform)] || null;
  if (initialHintShop) {
    storageSet({ [shopStorageKey(source.platform)]: initialOverride });
  }
  const initialShop = resolveShopContext({
    override: initialOverride,
    detected: detectShopFromDom(document, source),
  });

  const state = {
    shop: initialShop,
    shopKey: initialHintShop?.shop_key || '',
    shopEditing: !hasShopIdentity(initialShop),
    shopDraftName: initialShop.shop_name,
    shopDraftId: initialShop.shop_id,
    loading: false,
    error: '',
    coverageData: null,
    blocked: false,
    blockReason: '',
    importFile: null, // { filename, fileBase64, contentType }
    filenameWarning: '',
    importLoading: false,
    importError: '',
    importPreview: null,
    importResult: null,
    coverageStart: '',
    coverageEnd: '',
    targetHint: initialTargetHint,
    copiedRange: '',
  };

  function clearImportState() {
    state.importFile = null;
    state.filenameWarning = '';
    state.importError = '';
    state.importPreview = null;
    state.importResult = null;
    state.coverageStart = '';
    state.coverageEnd = '';
  }

  const bar = createShadowBar({
    id: 'pdd-ext-source-bar',
    title: source.shortLabel || source.label,
    drawerTitle: `${source.label} · 采集引导与导入`,
    defaultDrawerSize: 'wide',
    onDrawerChange: () => render(),
    onOpenSidePanel: () => void sendMessage({ type: MSG.OPEN_SIDE_PANEL }),
  });

  const extraStyle = document.createElement('style');
  extraStyle.textContent = `
    .ds-stack { display: flex; flex-direction: column; gap: 8px; }
    .ds-shop-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; border-radius: 9px; background: var(--sp-surface, #f5f5f7); border: 1px solid var(--sp-border-soft, #e8e8ed); }
    .ds-shop-info { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; }
    .ds-shop-name { font-weight: 600; color: var(--sp-fg, #1d1d1f); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ds-card { padding: 9px 11px; border-radius: 10px; border: 1px solid var(--sp-border-soft, #e8e8ed); background: var(--sp-bg, #ffffff); display: flex; flex-direction: column; gap: 6px; }
    .ds-card.tone-success { background: #f0fdf4; border-color: #bbf7d0; }
    .ds-card.tone-warn { background: #fffbeb; border-color: #fde68a; }
    .ds-card.tone-primary { background: #eff6ff; border-color: #bfdbfe; }
    .ds-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .ds-card-title { font-weight: 600; font-size: 12px; color: var(--sp-fg, #1d1d1f); }
    .ds-verdict { display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 999px; font-size: 12px; font-weight: 700; white-space: nowrap; }
    .ds-verdict.tone-success { background: #15803d; color: #ffffff; }
    .ds-verdict.tone-warn { background: #b45309; color: #ffffff; }
    .ds-verdict.tone-primary { background: #0071e3; color: #ffffff; }
    .ds-verdict.tone-neutral { background: #6e6e73; color: #ffffff; }
    .ds-action-main { font-size: 13px; font-weight: 600; color: var(--sp-fg, #1d1d1f); line-height: 1.4; }
    .ds-date-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 8px; border-radius: 7px; background: rgba(255, 255, 255, 0.88); border: 1px solid rgba(0, 0, 0, 0.08); }
    .ds-date-val { font-family: var(--sp-mono); font-size: 12px; font-weight: 600; color: var(--sp-fg, #1d1d1f); }
    .ds-pill { display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px; font-size: 12px; font-weight: 600; white-space: nowrap; flex-shrink: 0; }
    .ds-pill.tone-neutral { background: #f2f2f7; color: #424245; }
    .ds-pill.tone-success { background: #dcfce7; color: #15803d; }
    .ds-pill.tone-warn { background: #fef3c7; color: #b45309; }
    .ds-pill.tone-primary { background: #dbeafe; color: #1d4ed8; }
    .ds-hint { font-size: 12px; color: var(--sp-muted, #6e6e73); line-height: 1.5; }
    .ds-note { font-size: 12px; color: #424245; padding: 5px 8px; border-radius: 7px; background: rgba(255, 255, 255, 0.72); border: 1px solid rgba(0, 0, 0, 0.06); line-height: 1.5; }
    .ds-line { font-size: 12px; color: #424245; line-height: 1.45; }
    .ds-line b { color: #1d1d1f; font-weight: 600; }
    .ds-gap { font-size: 12px; color: #b45309; line-height: 1.45; }
    .ds-row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .ds-row-between { display: flex; gap: 8px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
    .ds-input { height: 26px; padding: 0 8px; border: 1px solid #d2d2d7; border-radius: 6px; font-size: 12px; min-width: 0; flex: 1 1 120px; background: #ffffff; color: #1d1d1f; }
    .ds-tag { display: inline-block; padding: 0 6px; margin: 1px 3px 1px 0; border-radius: 4px; background: #f2f2f7; font-size: 12px; font-family: var(--sp-mono); }
    .ds-tag.miss { background: #fef3c7; color: #b45309; }
    .ds-tag.stale { background: #dbeafe; color: #1d4ed8; }
    .ds-tag.ok { background: #dcfce7; color: #15803d; }
    .ds-drop { border: 1px dashed rgba(0, 113, 227, 0.45); border-radius: 10px; padding: 9px 11px; background: rgba(0, 113, 227, 0.04); display: flex; flex-direction: column; gap: 6px; transition: border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease; }
    .ds-drop.is-dragover { border-style: solid; border-color: var(--sp-primary, #0071e3); background: rgba(0, 113, 227, 0.10); box-shadow: 0 0 0 2px rgba(0, 113, 227, 0.16); }
    .ds-result { padding: 8px 10px; border-radius: 9px; border: 1px solid var(--sp-border-soft, #e8e8ed); display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
    .ds-result.tone-success { background: #f0fdf4; border-color: #bbf7d0; color: #166534; }
    .ds-result.tone-primary { background: #eff6ff; border-color: #bfdbfe; color: #1e3a8a; }
    .ds-cov-box { padding: 7px 8px; border-radius: 7px; background: rgba(255, 255, 255, 0.9); border: 1px solid #bfdbfe; display: flex; flex-direction: column; gap: 5px; }
    .ds-cov-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .ds-date-input { height: 26px; padding: 0 6px; border: 1px solid #d2d2d7; border-radius: 6px; font-size: 12px; font-family: var(--sp-mono); background: #ffffff; color: #1d1d1f; }
    .ds-flow { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 2px; }
    .ds-flow-step { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; border: 1px solid #e5e7eb; background: #f9fafb; color: #52525b; white-space: nowrap; }
    .ds-flow-step.is-done { background: #ecfdf5; border-color: #bbf7d0; color: #15803d; }
    .ds-flow-step.is-current { background: #0071e3; border-color: #0071e3; color: #ffffff; }
    .ds-flow-step.is-idle { background: #f3f4f6; color: #52525b; }
    .ds-flow-arrow { color: #9ca3af; font-size: 12px; padding: 0 2px; }
    .ds-flow-now { font-size: 12px; color: #1d1d1f; line-height: 1.5; }
    .ds-flow-now b { color: #0071e3; }
    .ds-flow-stack { display: flex; flex-direction: column; gap: 3px; }
    .ds-mini-btn { appearance: none; border: 1px solid var(--sp-border, #d2d2d7); background: #ffffff; color: #1d1d1f; border-radius: 6px; min-height: 24px; height: 24px; padding: 0 7px; font-size: 12px; font-weight: 600; font-family: var(--sp-font); cursor: pointer; white-space: nowrap; }
    .ds-mini-btn:hover { background: var(--sp-surface, #f5f5f7); }
    button.sb-badge { min-height: 24px; cursor: pointer; }
  `;
  bar.shadow.append(extraStyle);

  function getActiveSourceData() {
    const list = Array.isArray(state.coverageData?.sources) ? state.coverageData.sources : [];
    return list.find((s) => s.id === source.id) || list.find((s) => s.kind === source.kind) || null;
  }

  function buildStatusModels() {
    const srcData = getActiveSourceData();
    const today = state.coverageData?.today || srcData?.scope?.today || '';
    if (!srcData) {
      return {
        today,
        sourceData: null,
        view: null,
        action: summarizeActionPlan({ datasets: [], today }),
      };
    }
    const datasetItem = {
      dataset: {
        dataset_id: srcData.id || source.id,
        label: srcData.label || source.label,
        entity_kind: 'account',
        settle_days: srcData.settle_days ?? source.settleDays ?? 30,
      },
      scope: srcData.scope || null,
      coverage: srcData.coverage || {},
    };
    return {
      today,
      sourceData: srcData,
      view: buildDatasetStatusView(datasetItem, { today }),
      action: summarizeActionPlan({ datasets: [datasetItem], activeSpecId: datasetItem.dataset.dataset_id, today }),
    };
  }

  let coverageSeq = 0;

  async function refreshCoverage() {
    if (state.blocked) {
      render();
      return;
    }
    const seq = ++coverageSeq;
    state.loading = true;
    state.error = '';
    render();

    const riskResp = await sendMessage({ type: MSG.RISK_GET_STATE });
    if (seq !== coverageSeq) return;
    const brk = riskResp.ok ? riskResp.data?.breaks?.[DATASOURCE_RISK_SHOP_KEY(source.platform)] : null;
    if (brk?.broken) {
      state.loading = false;
      state.blocked = true;
      state.blockReason = brk.reason || '风控熔断中';
      render();
      return;
    }

    const query = { platform: source.platform };
    if (state.shopKey) {
      query.shop_key = state.shopKey;
    } else if (hasShopIdentity(state.shop)) {
      if (state.shop.shop_id) query.shop_id = state.shop.shop_id;
      if (state.shop.shop_name) query.shop_name = state.shop.shop_name;
    }

    const resp = await sendMessage({ type: MSG.DATASOURCES_COVERAGE, payload: query });
    if (seq !== coverageSeq) return;
    state.loading = false;
    if (!resp.ok) {
      if (resp.error === 'route_not_found') {
        state.error = '当前后端版本过旧，尚未包含统一数据源覆盖接口（/api/ext/v1/datasources/coverage），请重启/更新后端服务后刷新';
      } else {
        state.error = `读取资料库覆盖失败：${resp.error || '未知错误'}`;
      }
      render();
      return;
    }

    state.coverageData = resp.data;
    state.error = '';
    if (resp.data?.shop_known && resp.data?.shop?.shop_key && !state.shopKey && hasShopIdentity(state.shop)) {
      state.shopKey = resp.data.shop.shop_key;
    }
    render();
  }

  async function runImport({ dryRun }) {
    if (state.blocked || !state.importFile) return;
    if (!hasShopIdentity(state.shop) && !state.shopKey) {
      state.importError = '请先确认或选择当前店铺后再导入报表';
      state.shopEditing = true;
      bar.toggleDrawer(true, { userInitiated: true });
      render();
      return;
    }
    if (!dryRun && state.coverageStart && state.coverageEnd && state.coverageStart > state.coverageEnd) {
      state.importError = '本文件覆盖开始日期不能晚于结束日期';
      render();
      return;
    }

    state.importLoading = true;
    state.importError = '';
    if (dryRun) state.importResult = null;
    render();

    const payload = {
      platform: source.platform,
      fileBase64: state.importFile.fileBase64,
      filename: state.importFile.filename,
      contentType: state.importFile.contentType,
      kind: source.kind,
      dry_run: Boolean(dryRun),
    };
    if (state.shopKey) {
      payload.shop_key = state.shopKey;
    } else {
      if (state.shop.shop_id) payload.shop_id = state.shop.shop_id;
      if (state.shop.shop_name) payload.shop_name = state.shop.shop_name;
    }
    if (!dryRun) {
      if (state.coverageStart) payload.coverage_start = state.coverageStart;
      if (state.coverageEnd) payload.coverage_end = state.coverageEnd;
    }

    const resp = await sendMessage({ type: MSG.FINANCE_IMPORT_FILE, payload });
    state.importLoading = false;
    if (!resp.ok) {
      state.importError = `报表导入失败：${resp.error || '未知错误'}`;
      if (dryRun) state.importPreview = null;
      bar.toggleDrawer(true, { userInitiated: true });
      render();
      return;
    }

    if (dryRun) {
      state.importPreview = resp.data;
      state.importResult = null;
      const srcData = getActiveSourceData();
      const targetRec = state.targetHint ? { start: state.targetHint.start, end: state.targetHint.end } : srcData?.scope?.recommended || null;
      const defaults = computeDefaultCoverageRange(targetRec, resp.data);
      state.coverageStart = defaults.coverageStart;
      state.coverageEnd = defaults.coverageEnd;
      bar.toggleDrawer(true, { userInitiated: true });
      render();
    } else {
      state.importResult = resp.data;
      state.importPreview = null;
      state.importFile = null;
      state.filenameWarning = '';
      if (state.targetHint && state.coverageStart && state.coverageEnd && state.coverageStart <= state.targetHint.start && state.coverageEnd >= state.targetHint.end) {
        state.targetHint = null;
        storageSet({ datasourceTargetHint: null });
      }
      if (resp.data?.shop?.shop_key) {
        state.shopKey = resp.data.shop.shop_key;
      }
      await refreshCoverage();
    }
  }

  async function handlePickFile(file) {
    if (!file || state.blocked) return;
    const hint = checkFilenameHint(source, file.name);
    if (!/\.(xlsx|csv)$/i.test(String(file.name || ''))) {
      state.importError = hint.warning || '仅支持 .csv 或 .xlsx 报表文件';
      bar.toggleDrawer(true, { userInitiated: true });
      render();
      return;
    }
    state.filenameWarning = hint.ok ? '' : hint.warning;
    state.importError = '';
    try {
      const fileBase64 = await readFileAsBase64(file);
      state.importFile = {
        filename: file.name || `${source.kind}_report.csv`,
        fileBase64,
        contentType: file.type || '',
      };
      await runImport({ dryRun: true });
    } catch (err) {
      state.importError = String(err?.message || err);
      bar.toggleDrawer(true, { userInitiated: true });
      render();
    }
  }

  // ---- 被动风控哨兵 ----
  const sentinel = startRiskSentinel({
    onRiskHit: (hit) => {
      state.blocked = true;
      state.blockReason = hit.reason || '检测到平台风控信号，已立即熔断暂停';
      void sendMessage({
        type: MSG.RISK_TRIGGER_BREAK,
        payload: {
          shopKey: DATASOURCE_RISK_SHOP_KEY(source.platform),
          platform: source.platform,
          reason: state.blockReason,
          source: 'source_bar',
        },
      });
      bar.toggleDrawer(true, { force: true });
      render();
    },
  });

  // ---- 渲染 ----
  function renderShopChip() {
    const has = hasShopIdentity(state.shop);
    const label = has ? state.shop.shop_name || state.shop.shop_id : '未识别店铺';
    const srcLabel = { manual: '手动', dom: '自动识别', none: '' }[state.shop.source] || '';
    return el(
      'button',
      {
        type: 'button',
        className: `sb-badge tone-${has ? 'success' : 'warn'}`,
        title: has ? `店铺：${label}（${srcLabel}）· 点击切换` : '请先确认当前店铺，订单与售后按店铺存放',
        onClick: () => {
          state.shopEditing = true;
          bar.toggleDrawer(true, { userInitiated: true });
          render();
        },
      },
      `店铺：${label}`,
    );
  }

  function applyTargetHintShop(hint, knownShops = []) {
    const targetShop = findTargetHintShop(hint, knownShops);
    if (!targetShop || !hasShopIdentity(targetShop)) return false;
    if (state.shop.shop_name === targetShop.shop_name && state.shop.shop_id === targetShop.shop_id) {
      if (targetShop.shop_key && !state.shopKey) state.shopKey = targetShop.shop_key;
      return false;
    }
    const saved = { shop_name: targetShop.shop_name, shop_id: targetShop.shop_id };
    state.shop = { ...saved, source: 'manual' };
    state.shopKey = targetShop.shop_key || '';
    state.shopDraftName = saved.shop_name;
    state.shopDraftId = saved.shop_id;
    state.shopEditing = false;
    clearImportState();
    storageSet({ [shopStorageKey(source.platform)]: saved });
    void refreshCoverage();
    return true;
  }

  function renderSplitShopWarningCard() {
    const warn = findSplitShopWarning({
      shop: state.shop,
      shopKnown: state.coverageData?.shop_known,
      knownShops: state.coverageData?.shops,
    });
    if (!warn) return null;
    const existingNames = warn.knownShops.map((s) => s.shop_name || s.shop_id || s.shop_key).slice(0, 3).join('、');
    const single = warn.knownShops.length === 1 ? warn.knownShops[0] : null;
    return el(
      'div',
      { className: 'ds-card tone-warn' },
      el('div', { className: 'ds-card-title' }, '提醒：检测到新店铺名称，注意避免重复建店'),
      el(
        'div',
        { className: 'ds-hint' },
        `当前页识别为「${warn.detectedLabel}」（尚未建店），但资料库已有同平台店铺（${existingNames}）。若为同一家店，请先归属到已有店铺，避免推广与订单数据分裂。`,
      ),
      el(
        'div',
        { className: 'ds-row' },
        single
          ? el(
              'button',
              {
                type: 'button',
                className: 'sb-btn sb-btn-primary',
                onClick: () => {
                  const picked = { shop_name: single.shop_name || '', shop_id: single.shop_id || '' };
                  state.shop = { ...picked, source: 'manual' };
                  state.shopKey = single.shop_key;
                  state.shopDraftName = picked.shop_name;
                  state.shopDraftId = picked.shop_id;
                  state.shopEditing = false;
                  clearImportState();
                  storageSet({ [shopStorageKey(source.platform)]: picked });
                  void refreshCoverage();
                },
              },
              `归属到「${single.shop_name || single.shop_id || single.shop_key}」`,
            )
          : el(
              'button',
              {
                type: 'button',
                className: 'sb-btn sb-btn-primary',
                onClick: () => {
                  state.shopEditing = true;
                  render();
                },
              },
              '选择已有店铺',
            ),
      ),
    );
  }

  function renderShopBar() {
    const has = hasShopIdentity(state.shop);
    const label = has ? state.shop.shop_name || state.shop.shop_id : '未识别店铺';
    const srcLabel = { manual: '手动确认', dom: '自动识别', none: '请先确认' }[state.shop.source] || '';
    return el(
      'div',
      { className: 'ds-shop-bar' },
      el(
        'div',
        { className: 'ds-shop-info' },
        el('span', { className: 'ds-hint' }, '当前店铺'),
        el('span', { className: 'ds-shop-name', title: label }, label),
        srcLabel ? el('span', { className: `ds-pill tone-${has ? 'neutral' : 'warn'}` }, srcLabel) : null,
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'ds-mini-btn',
          onClick: () => {
            state.shopEditing = !state.shopEditing;
            render();
          },
        },
        state.shopEditing ? '完成' : '切换店铺',
      ),
    );
  }

  function renderShopEditor() {
    const knownShops = Array.isArray(state.coverageData?.shops) ? state.coverageData.shops : [];
    const shopPicker = knownShops.length
      ? el(
          'select',
          {
            className: 'sb-select',
            'aria-label': '切换已登记店铺',
            title: state.shop?.shop_name || state.shop?.shop_id || '切换已登记店铺',
            onChange: (e) => {
              const picked = knownShops.find((s) => s.shop_key === e.target.value);
              if (!picked) return;
              const nextShop = {
                shop_name: picked.shop_name || '',
                shop_id: picked.shop_id || '',
              };
              state.shop = { ...nextShop, source: 'manual' };
              state.shopKey = picked.shop_key;
              state.shopDraftName = nextShop.shop_name;
              state.shopDraftId = nextShop.shop_id;
              state.shopEditing = false;
              clearImportState();
              storageSet({ [shopStorageKey(source.platform)]: nextShop });
              void refreshCoverage();
            },
          },
          el('option', { value: '' }, '快速切换已登记店铺…'),
          ...knownShops.map((s) => {
            const matched =
              (state.shopKey && s.shop_key === state.shopKey) ||
              (state.shop.shop_id && s.shop_id && s.shop_id === state.shop.shop_id) ||
              (!state.shop.shop_id && s.shop_name && s.shop_name === state.shop.shop_name);
            return el(
              'option',
              { value: s.shop_key, selected: Boolean(matched) },
              s.shop_name || s.shop_id || s.shop_key,
            );
          }),
        )
      : null;

    return el(
      'div',
      { className: 'ds-card tone-warn' },
      el(
        'div',
        { className: 'ds-card-head' },
        el('span', { className: 'ds-card-title' }, '确认或切换当前店铺'),
        hasShopIdentity(state.shop)
          ? el(
              'button',
              {
                type: 'button',
                className: 'ds-mini-btn',
                onClick: () => {
                  state.shopEditing = false;
                  render();
                },
              },
              '收起',
            )
          : null,
      ),
      shopPicker ? el('div', { className: 'ds-row' }, shopPicker) : null,
      el(
        'div',
        { className: 'ds-row' },
        el('input', {
          className: 'ds-input',
          placeholder: '店铺名称（必填其一）',
          value: state.shopDraftName || '',
          onInput: (e) => {
            state.shopDraftName = e.target.value;
          },
        }),
        el('input', {
          className: 'ds-input',
          placeholder: '店铺 ID（可选）',
          value: state.shopDraftId || '',
          onInput: (e) => {
            state.shopDraftId = e.target.value;
          },
        }),
      ),
      el(
        'div',
        { className: 'ds-row' },
        el(
          'button',
          {
            type: 'button',
            className: 'sb-btn sb-btn-primary',
            onClick: () => {
              const nextShop = {
                shop_name: String(state.shopDraftName || '').trim(),
                shop_id: String(state.shopDraftId || '').trim(),
              };
              if (!hasShopIdentity(nextShop)) {
                bar.setLiveTicker('请至少填写店铺名称或店铺 ID', 'warn');
                return;
              }
              state.shop = { ...nextShop, source: 'manual' };
              state.shopKey = '';
              state.shopEditing = false;
              clearImportState();
              storageSet({ [shopStorageKey(source.platform)]: nextShop });
              void refreshCoverage();
            },
          },
          '保存店铺',
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'sb-btn sb-btn-ghost',
            onClick: () => {
              storageSet({ [shopStorageKey(source.platform)]: null });
              const detected = detectShopFromDom(document, source);
              state.shop = detected;
              state.shopKey = '';
              state.shopDraftName = detected.shop_name;
              state.shopDraftId = detected.shop_id;
              state.shopEditing = !hasShopIdentity(detected);
              clearImportState();
              void refreshCoverage();
            },
          },
          '改用页面自动识别',
        ),
      ),
    );
  }

  function rangeTags(ranges, cls, limit = 6) {
    const list = Array.isArray(ranges) ? ranges : [];
    const shown = list.slice(0, limit).map((r) => el('span', { className: `ds-tag ${cls}` }, formatRange(r)));
    if (list.length > limit) shown.push(el('span', { className: 'ds-hint' }, `等 ${list.length} 段`));
    return shown;
  }

  function renderTargetHintCard() {
    const h = state.targetHint;
    if (!h?.start || !h?.end) return null;
    const rangeText = `${h.start} ~ ${h.end}`;
    const targetShop = findTargetHintShop(h, state.coverageData?.shops || []);
    const targetShopLabel = targetShop?.shop_name || targetShop?.shop_id || '';
    return el(
      'div',
      { className: 'ds-card tone-warn' },
      el(
        'div',
        { className: 'ds-card-head' },
        el('span', { className: 'ds-verdict tone-warn' }, '工作台指定补采目标'),
        el(
          'button',
          {
            type: 'button',
            className: 'ds-mini-btn',
            onClick: () => {
              state.targetHint = null;
              storageSet({ datasourceTargetHint: null });
              render();
            },
          },
          '清除目标',
        ),
      ),
      targetShopLabel
        ? el('div', { className: 'ds-hint' }, `目标店铺：${targetShopLabel}（已自动与当前采集条对齐）`)
        : null,
      el('div', { className: 'ds-action-main' }, `建议在当前页按 ${rangeText} 导出「${source.shortLabel}」报表`),
      el(
        'div',
        { className: 'ds-date-bar' },
        el('span', { className: 'ds-date-val' }, rangeText),
        el(
          'button',
          {
            type: 'button',
            className: 'ds-mini-btn',
            onClick: () => {
              try {
                void navigator.clipboard?.writeText(rangeText);
              } catch {
                // ignore
              }
              state.copiedRange = rangeText;
              render();
              setTimeout(() => {
                if (state.copiedRange === rangeText) {
                  state.copiedRange = '';
                  render();
                }
              }, 1500);
            },
          },
          state.copiedRange === rangeText ? '已复制' : '复制日期',
        ),
      ),
    );
  }

  function renderCoverageCard(view, action) {
    if (state.error) {
      return el(
        'div',
        { className: 'ds-card' },
        el('div', { className: 'sb-banner-danger' }, state.error),
        el(
          'div',
          { className: 'ds-row' },
          el('button', { type: 'button', className: 'sb-btn', onClick: () => void refreshCoverage() }, '重新检查'),
        ),
      );
    }
    if (!view || !action || action.verdictState === 'loading') {
      return el(
        'div',
        { className: 'ds-card' },
        el('div', { className: 'ds-card-title' }, `${source.label} · 覆盖检查`),
        el('div', { className: 'ds-hint' }, state.loading ? '正在根据资料库计算覆盖与缺口…' : '等待检查资料库覆盖范围'),
        source.limitsNote ? el('div', { className: 'ds-note' }, `提示：${source.limitsNote}`) : null,
      );
    }

    const bullets = [];
    if (action.missingDays > 0) {
      bullets.push(
        el(
          'div',
          { className: 'ds-line' },
          el('b', null, `缺失 ${action.missingDays} 天：`),
          ...rangeTags(action.missingRanges, 'miss'),
        ),
      );
    }
    if (action.staleDays > 0) {
      bullets.push(
        el(
          'div',
          { className: 'ds-line' },
          el('b', null, `待刷新 ${action.staleDays} 天（${action.settleDays || source.settleDays}天内未结算）：`),
          ...rangeTags(action.staleRanges, 'stale'),
        ),
      );
    }
    if (!action.copyDateText && action.freshUnsettledDays > 0) {
      bullets.push(
        el(
          'div',
          { className: 'ds-line' },
          el('b', null, '结算期说明：'),
          ...rangeTags(action.freshUnsettledRanges, 'ok'),
          el('span', { className: 'ds-hint' }, `今日已更新，次日可按需导出刷新`),
        ),
      );
    }

    return el(
      'div',
      { className: `ds-card tone-${action.tone}` },
      el(
        'div',
        { className: 'ds-card-head' },
        el('span', { className: `ds-verdict tone-${action.tone}` }, action.verdictText),
        el('span', { className: `ds-pill tone-${action.tone}` }, action.badgeText),
      ),
      el('div', { className: 'ds-action-main' }, action.headline),
      action.copyDateText
        ? el(
            'div',
            { className: 'ds-date-bar' },
            el('span', { className: 'ds-date-val' }, action.copyDateText),
            el(
              'button',
              {
                type: 'button',
                className: 'ds-mini-btn',
                onClick: () => {
                  try {
                    void navigator.clipboard?.writeText(action.copyDateText);
                  } catch {
                    // ignore
                  }
                  state.copiedRange = action.copyDateText;
                  render();
                  setTimeout(() => {
                    if (state.copiedRange === action.copyDateText) {
                      state.copiedRange = '';
                      render();
                    }
                  }, 1500);
                },
              },
              state.copiedRange === action.copyDateText ? '已复制' : '复制日期',
            ),
          )
        : null,
      el('div', { className: 'ds-line' }, el('b', null, '已有：'), view.have.headline),
      view.have.hasData ? el('div', { className: 'ds-hint' }, view.have.breakdown) : null,
      view.have.gapsText ? el('div', { className: 'ds-gap' }, view.have.gapsText) : null,
      ...bullets,
      source.limitsNote ? el('div', { className: 'ds-note' }, `导出须知：${source.limitsNote}`) : null,
    );
  }

  function renderFlowCard(action) {
    const flow = source.flow || [];
    if (!flow.length) return null;
    const { steps, allIdle } = computeFlowState(flow, {
      onEntryPage: true,
      hasPreview: Boolean(state.importPreview),
      hasResult: Boolean(state.importResult),
      needsCollect: action.verdictState === 'loading' ? true : Boolean(action.needsCollect),
    });
    const ICON = { done: '✓', current: '●', todo: '', idle: '' };
    const chain = [];
    steps.forEach((s, i) => {
      if (i > 0) chain.push(el('span', { className: 'ds-flow-arrow' }, '→'));
      chain.push(
        el(
          'span',
          { className: `ds-flow-step is-${s.status}`, title: s.detail },
          `${ICON[s.status] ? `${ICON[s.status]} ` : ''}${i + 1} ${s.title}`,
        ),
      );
    });
    const current = steps.filter((s) => s.status === 'current');
    let nowLine;
    if (allIdle) {
      nowLine = el('div', { className: 'ds-hint' }, '今日无需采集，需要补历史时仍可按以上流程导出并拖入');
    } else if (steps.every((s) => s.status === 'done')) {
      nowLine = el('div', { className: 'ds-flow-now' }, el('b', null, '✓ 本次采集与入库已完成'));
    } else {
      nowLine = el(
        'div',
        { className: 'ds-flow-stack' },
        ...current.map((s) =>
          el('div', { className: 'ds-flow-now' }, el('b', null, `${steps.indexOf(s) + 1} ${s.title}：`), s.detail),
        ),
      );
    }

    return el(
      'div',
      { className: 'ds-card' },
      el(
        'div',
        { className: 'ds-card-head' },
        el('span', { className: 'ds-card-title' }, '采集流程'),
        el('span', { className: 'ds-hint' }, `共 ${steps.length} 步`),
      ),
      el('div', { className: 'ds-flow' }, ...chain),
      nowLine,
    );
  }

  function renderImportCard() {
    const pv = state.importPreview;
    const res = state.importResult;
    const fileInput = el('input', {
      type: 'file',
      accept: source.accept || '.csv,.xlsx',
      style: { display: 'none' },
      onChange: (e) => {
        const f = e.target?.files?.[0];
        if (f) void handlePickFile(f);
        if (e.target) e.target.value = '';
      },
    });

    let dragDepth = 0;
    const dropBox = el(
      'div',
      {
        className: 'ds-drop',
        onDragenter: (e) => {
          e.preventDefault();
          dragDepth += 1;
          dropBox.classList.add('is-dragover');
        },
        onDragover: (e) => {
          e.preventDefault();
          dropBox.classList.add('is-dragover');
        },
        onDragleave: () => {
          dragDepth = Math.max(0, dragDepth - 1);
          if (dragDepth === 0) dropBox.classList.remove('is-dragover');
        },
        onDrop: (e) => {
          e.preventDefault();
          dragDepth = 0;
          dropBox.classList.remove('is-dragover');
          const f = e.dataTransfer?.files?.[0];
          if (f) void handlePickFile(f);
        },
      },
      fileInput,
      el(
        'div',
        { className: 'ds-row-between' },
        el('span', { className: 'ds-card-title' }, `导入「${source.shortLabel}」报表 (${source.accept || '.csv / .xlsx'})`),
        el(
          'button',
          {
            type: 'button',
            className: pv ? 'sb-btn' : 'sb-btn sb-btn-primary',
            disabled: state.importLoading || state.blocked,
            onClick: () => fileInput.click(),
          },
          state.importLoading ? '解析中…' : '选择文件',
        ),
      ),
      el('div', { className: 'ds-hint' }, '支持将刚下载的官方报表拖放到此处，试算核对行数与覆盖日期后再入库。'),
    );

    const details = [];
    if (state.filenameWarning) {
      details.push(el('div', { className: 'sb-banner-warn' }, `提醒：${state.filenameWarning}`));
    }
    if (state.importError) {
      details.push(el('div', { className: 'sb-banner-danger' }, state.importError));
    }

    if (res) {
      const t = res.totals || {};
      details.push(
        el(
          'div',
          { className: 'ds-result tone-success' },
          el(
            'div',
            { className: 'ds-row-between' },
            el('b', null, `✓ 入库完成：新增 ${t.inserted ?? 0} 行 · 更新 ${t.updated ?? 0} 行`),
            el(
              'button',
              {
                type: 'button',
                className: 'ds-mini-btn',
                onClick: () => {
                  state.importResult = null;
                  render();
                },
              },
              '关闭',
            ),
          ),
          ...(res.sheets || []).map((s) => {
            const covRange =
              s.coverage_applied?.start && s.coverage_applied?.end
                ? ` · 记录覆盖 ${s.coverage_applied.start} ~ ${s.coverage_applied.end}`
                : s.date_start && s.date_end
                  ? ` · 文件日期 ${s.date_start} ~ ${s.date_end}`
                  : '';
            return el(
              'div',
              { className: 'ds-hint' },
              `• ${s.kind_label || s.kind}：共 ${s.row_count ?? 0} 行（+${s.inserted ?? 0} / 更新 ${s.updated ?? 0}）${covRange}`,
            );
          }),
        ),
      );
    } else if (pv) {
      const t = pv.totals || {};
      const totalRows = t.received ?? (t.would_insert ?? 0) + (t.would_update ?? 0);
      const canConfirm = totalRows > 0 || Boolean(state.coverageStart && state.coverageEnd);
      details.push(
        el(
          'div',
          { className: 'ds-result tone-primary' },
          el(
            'b',
            null,
            `入库试算${pv.filename ? `（${pv.filename}）` : ''}：将新增 ${t.would_insert ?? 0} 行 · 更新 ${t.would_update ?? 0} 行`,
          ),
          pv.shop_known === false
            ? el('div', { className: 'sb-banner-warn' }, `首次导入该店铺：将新建资料目录「${pv.shop?.dir_name || pv.shop?.shop_name || ''}」`)
            : null,
          ...(pv.sheets || []).map((s) => {
            const minD = s.rows_date_min || s.date_start || '';
            const maxD = s.rows_date_max || s.date_end || '';
            const rangeText = minD && maxD ? `${minD} ~ ${maxD}` : '无日期';
            return el(
              'div',
              { className: 'ds-hint' },
              `• ${s.kind_label || s.kind}：共 ${s.row_count ?? 0} 行（新增 ${s.would_insert ?? 0} · 更新 ${s.would_update ?? 0}）· 文件实际日期 ${rangeText}`,
            );
          }),
          el(
            'div',
            { className: 'ds-cov-box' },
            el('div', { className: 'ds-card-title' }, '本文件覆盖日期（可修改）'),
            el(
              'div',
              { className: 'ds-cov-row' },
              el('input', {
                type: 'date',
                className: 'ds-date-input',
                'aria-label': '覆盖开始日期',
                value: state.coverageStart || '',
                disabled: state.importLoading,
                onChange: (e) => {
                  state.coverageStart = e.target.value;
                  render();
                },
              }),
              el('span', { className: 'ds-hint' }, '至'),
              el('input', {
                type: 'date',
                className: 'ds-date-input',
                'aria-label': '覆盖结束日期',
                value: state.coverageEnd || '',
                disabled: state.importLoading,
                onChange: (e) => {
                  state.coverageEnd = e.target.value;
                  render();
                },
              }),
            ),
            el(
              'div',
              { className: 'ds-hint' },
              '默认取「建议区间 ∪ 文件实际日期」，筛选范围内没有订单/售后的空日期也会一并标记为已采。',
            ),
          ),
          el(
            'div',
            { className: 'ds-row' },
            el(
              'button',
              {
                type: 'button',
                className: 'sb-btn sb-btn-success',
                disabled: state.importLoading || state.blocked || !canConfirm,
                onClick: () => void runImport({ dryRun: false }),
              },
              state.importLoading ? '入库中…' : totalRows > 0 ? `确认入库 ${totalRows} 行` : '确认记录覆盖',
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'sb-btn sb-btn-ghost',
                disabled: state.importLoading,
                onClick: () => {
                  clearImportState();
                  render();
                },
              },
              '取消',
            ),
          ),
        ),
      );
    }

    return el('div', { className: 'ds-stack' }, dropBox, ...details);
  }

  function render() {
    const { view, action } = buildStatusModels();
    const busy = state.loading || state.importLoading;
    const platLabel = PLATFORM_LABELS[source.platform] || source.platform;

    let badge = ['检查中', 'neutral'];
    if (state.blocked) badge = ['风控熔断', 'danger'];
    else if (state.error) badge = ['连接异常', 'danger'];
    else if (state.importPreview) {
      const t = state.importPreview.totals || {};
      badge = [`试算待入库 ${t.received ?? (t.would_insert ?? 0) + (t.would_update ?? 0)} 行`, 'primary'];
    } else if (action.verdictState === 'done') badge = ['✓ 无需采集', 'success'];
    else if (action.verdictState === 'refresh') badge = ['↻ 需要刷新', 'primary'];
    else if (action.verdictState === 'collect') badge = ['● 需要采集', 'warn'];
    bar.setBadge(badge[0], badge[1]);

    const scopeText = action.copyDateText
      ? `建议 ${action.copyDateText.replace(/^\d{4}-/, '').replace(/ ~ \d{4}-/, '~')}${action.badgeText ? ` · ${action.badgeText}` : ''}`
      : action.verdictState === 'done'
        ? '✓ 今日已完成'
        : state.loading
          ? '覆盖检查中…'
          : '待检查';

    bar.setMidContent(
      el('span', { className: 'sb-badge tone-neutral', title: `${platLabel} · ${source.label}` }, `${platLabel} · ${source.label}`),
      renderShopChip(),
      el('span', { className: `sb-badge tone-${action.tone || 'neutral'}`, title: action.headline || '' }, scopeText),
    );

    const topFileInput = el('input', {
      type: 'file',
      accept: source.accept || '.csv,.xlsx',
      style: { display: 'none' },
      onChange: (e) => {
        const f = e.target?.files?.[0];
        if (f) void handlePickFile(f);
        if (e.target) e.target.value = '';
      },
    });
    const pv = state.importPreview;
    const pvTotal = pv ? pv.totals?.received ?? (pv.totals?.would_insert ?? 0) + (pv.totals?.would_update ?? 0) : 0;
    const pvCanConfirm = Boolean(pv) && (pvTotal > 0 || Boolean(state.coverageStart && state.coverageEnd));
    const drawerOpen = bar.isDrawerOpen();

    bar.setActions(
      topFileInput,
      el(
        'button',
        {
          type: 'button',
          className: pv ? 'sb-btn' : 'sb-btn sb-btn-primary',
          disabled: busy || state.blocked,
          title: `选择或拖入刚导出的${source.shortLabel}报表文件`,
          onClick: () => topFileInput.click(),
        },
        state.importLoading ? '解析中…' : '导入报表',
      ),
      pv
        ? el(
            'button',
            {
              type: 'button',
              className: 'sb-btn sb-btn-success',
              disabled: busy || state.blocked || !pvCanConfirm,
              onClick: () => void runImport({ dryRun: false }),
            },
            pvTotal > 0 ? `确认入库 ${pvTotal}` : '确认记录覆盖',
          )
        : null,
      state.blocked
        ? el(
            'button',
            {
              type: 'button',
              className: 'sb-btn sb-btn-danger',
              onClick: () => {
                sentinel.reset();
                state.blocked = false;
                state.blockReason = '';
                void sendMessage({
                  type: MSG.RISK_RESET_MANUAL,
                  payload: { shopKey: DATASOURCE_RISK_SHOP_KEY(source.platform) },
                }).then(() => refreshCoverage());
              },
            },
            '已完成验证，解除熔断',
          )
        : el(
            'button',
            {
              type: 'button',
              className: `sb-btn ${drawerOpen ? 'is-active' : 'sb-btn-ghost'}`,
              'aria-expanded': drawerOpen ? 'true' : 'false',
              onClick: () => bar.toggleDrawer(undefined, { userInitiated: true }),
            },
            '引导/导入',
          ),
      el(
        'button',
        {
          type: 'button',
          className: 'sb-btn sb-btn-ghost',
          title: '打开浏览器侧边栏数据采集中心',
          onClick: () => void sendMessage({ type: MSG.OPEN_SIDE_PANEL }),
        },
        '侧边栏',
      ),
    );

    if (state.blocked) {
      bar.setLiveTicker(`风控熔断：${state.blockReason}`, 'danger');
    } else if (state.importError || state.error) {
      bar.setLiveTicker(state.importError || state.error, 'danger');
    } else if (pv) {
      const t = pv.totals || {};
      bar.setLiveTicker(`试算完成：新增 ${t.would_insert ?? 0} · 更新 ${t.would_update ?? 0}，核对覆盖日期后确认入库`, 'primary');
    } else if (state.importResult) {
      const t = state.importResult.totals || {};
      bar.setLiveTicker(`入库完成：新增 ${t.inserted ?? 0} · 更新 ${t.updated ?? 0}`, 'success');
    } else if (action.headline) {
      bar.setLiveTicker(action.headline, action.tone || 'neutral');
    }

    bar.setDrawerContent(
      el(
        'div',
        { className: 'ds-stack' },
        state.blocked
          ? el('div', { className: 'sb-banner-danger' }, `已熔断：${state.blockReason}。请人工处理验证/登录后点击「已完成验证，解除熔断」。`)
          : null,
        renderShopBar(),
        renderSplitShopWarningCard(),
        state.shopEditing || !hasShopIdentity(state.shop) ? renderShopEditor() : null,
        renderTargetHintCard(),
        renderCoverageCard(view, action),
        renderFlowCard(action),
        renderImportCard(),
      ),
    );
  }

  // ---- 初始化 ----
  render();
  await refreshCoverage();
  if (state.targetHint) {
    applyTargetHintShop(state.targetHint, state.coverageData?.shops || []);
  }
  // 仅当用户主动从工作台带 targetHint 跳转时自动展开抽屉，默认保持轻量顶条不遮挡宿主页
  if (state.targetHint) {
    bar.toggleDrawer(true, { force: true });
  }

  // SPA 页头异步渲染：首屏未识别店铺时延迟重试只读识别
  const detectTimers = [2000, 6000].map((delay) =>
    setTimeout(() => {
      if (!isRuntimeContextValid()) return;
      if (state.shop.source !== 'none') return;
      const detected = detectShopFromDom(document, source);
      if (hasShopIdentity(detected)) {
        state.shop = detected;
        state.shopEditing = false;
        state.shopDraftName = detected.shop_name;
        state.shopDraftId = detected.shop_id;
        void refreshCoverage();
      }
    }, delay),
  );

  const onRuntimeMessage = (message) => {
    if (message?.type === MSG.RISK_STATE_CHANGED) {
      const brk = message.breaks?.[DATASOURCE_RISK_SHOP_KEY(source.platform)];
      if (brk?.broken) {
        state.blocked = true;
        state.blockReason = brk.reason || '风控熔断中';
        render();
      } else if (state.blocked) {
        sentinel.reset();
        state.blocked = false;
        state.blockReason = '';
        void refreshCoverage();
      }
    } else if (message?.type === MSG.BRIDGE_SETTINGS_CHANGED) {
      void refreshCoverage();
    } else if (message?.type === MSG.DATASOURCE_DATA_UPDATED) {
      if (message.kind === 'merge' && (!message.platform || message.platform === source.platform)) {
        const srcShop = message.sourceShop || null;
        const tgtShop = message.targetShop || null;
        if (state.targetHint && srcShop && matchesShopIdentity(state.targetHint, srcShop, { currentShopKey: state.targetHint.shop_key })) {
          state.targetHint = null;
        }
        // 直接使用广播携带的 sourceShop/targetShop，仅迁移当前停留在已合并来源店的标签页
        if (
          srcShop &&
          tgtShop &&
          (tgtShop.shop_name || tgtShop.shop_id) &&
          matchesShopIdentity(state.shop, srcShop, { currentShopKey: state.shopKey })
        ) {
          state.shop = { shop_name: tgtShop.shop_name || '', shop_id: tgtShop.shop_id || '', source: 'manual' };
          state.shopKey = tgtShop.shop_key || message.shopKey || '';
          state.shopDraftName = state.shop.shop_name;
          state.shopDraftId = state.shop.shop_id;
          state.shopEditing = false;
          clearImportState();
        }
        void refreshCoverage();
      } else if (!message.platform || message.platform === source.platform) {
        void refreshCoverage();
      }
    } else if (message?.type === MSG.DATASOURCE_TARGET_HINT_UPDATED) {
      const next = parseTargetHint(message.hint, source.id);
      if (next) {
        state.targetHint = next;
        const switched = applyTargetHintShop(next, state.coverageData?.shops || []);
        if (document.visibilityState === 'visible') {
          bar.toggleDrawer(true, { userInitiated: true });
        }
        if (!switched) render();
      }
    }
  };
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener(onRuntimeMessage);
    }
  } catch {
    // ignore invalidated context
  }

  // SPA 路由监听：若切到另一财务数据源则切换上下文；若离开订单/售后路径（例如跳往发布页）立即卸载避免冲突
  const routeTimer = setInterval(() => {
    if (!isRuntimeContextValid()) {
      clearInterval(routeTimer);
      for (const t of detectTimers) clearTimeout(t);
      featureGate?.destroy?.();
      sentinel.stop();
      return;
    }
    if (window.location.href === lastHref) return;
    lastHref = window.location.href;
    const nextSource = matchDatasourceByUrl(lastHref);
    if (!nextSource || nextSource.importer !== 'finance') {
      clearInterval(routeTimer);
      for (const t of detectTimers) clearTimeout(t);
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
          chrome.runtime.onMessage.removeListener(onRuntimeMessage);
        }
      } catch {
        // ignore invalidated context
      }
      coverageSeq += 1;
      featureGate?.destroy?.();
      sentinel.stop();
      bar.destroy();
      window.__PDD_EXT_SOURCE_BAR_MOUNTED__ = false;
      return;
    }
    if (nextSource.id !== source.id) {
      source = nextSource;
      bar.setTitle?.(source.shortLabel || source.label);
      const drawerTitleEl = bar.drawerEl.querySelector('.sb-drawer-title');
      if (drawerTitleEl) {
        drawerTitleEl.textContent = `${source.label} · 采集引导与导入`;
      }
      state.targetHint = null;
      clearImportState();
      void storageGet(['datasourceTargetHint']).then((s) => {
        state.targetHint = parseTargetHint(s.datasourceTargetHint, source.id);
        const switched = state.targetHint ? applyTargetHintShop(state.targetHint, state.coverageData?.shops || []) : false;
        if (!switched) render();
      });
      void refreshCoverage();
    }
  }, 1500);
  } catch (err) {
    window.__PDD_EXT_SOURCE_BAR_MOUNTED__ = false;
    console.error('[source_bar] 初始化失败:', err);
  }
})();
