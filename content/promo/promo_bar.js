/**
 * 推广报表页悬浮采集条入口（Classic Content Script，动态导入 ES Modules）。
 *
 * 半自动边界：
 * - 插件只告诉用户「去哪个报表、选什么日期」，由用户自己在平台页面操作日期 / 翻页；
 * - 点击「采集当前页」仅只读读取当前已渲染的表格（或用户开启的被动接口捕获），不发起平台请求；
 * - 「确认入库」前先试算并展示新增 / 更新 / 跳过已结算数量，用户确认后才落盘；
 * - 命中滑块 / 验证码 / 登录失效 / 429 / 403 立即熔断，绝不自动刷新或重试。
 */

(async () => {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) return;
  if (window.top !== window) return;
  if (window.__PDD_EXT_PROMO_BAR_MOUNTED__) return;
  window.__PDD_EXT_PROMO_BAR_MOUNTED__ = true;

  const load = (p) => import(chrome.runtime.getURL(p));
  const [protocolMod, domMod, shadowBarMod, sentinelMod, specsMod, scopeMod, metricsMod, tableMod, shopMod, collectorMod] =
    await Promise.all([
      load('shared/protocol.js'),
      load('shared/dom_primitives.js'),
      load('content/shadow_bar.js'),
      load('content/risk_sentinel.js'),
      load('shared/promo/page_specs.js'),
      load('shared/promo/scope_view.js'),
      load('shared/promo/metrics.js'),
      load('content/promo/table_extractor.js'),
      load('content/promo/shop_context.js'),
      load('content/promo/promo_collector.js'),
    ]);

  const { MSG } = protocolMod;
  const { el } = domMod;
  const { createShadowBar } = shadowBarMod;
  const { startRiskSentinel } = sentinelMod;
  const {
    PROMO_RISK_SHOP_KEY,
    buildPromoFlow,
    computeFlowState,
    getPromoPlatform,
    isPromoEntryPage,
    listPromoSpecs,
    matchPromoPlatform,
  } = specsMod;
  const {
    buildDatasetStatusView,
    describeScope,
    formatRange,
    shortDate,
    summarizeActionPlan,
  } = scopeMod;
  const { PROMO_METRIC_LABELS } = metricsMod;
  const { findBestTable } = tableMod;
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
  const { PROMO_STATES, createPromoCollector } = collectorMod;

  const platform = matchPromoPlatform(window.location.href);
  if (!platform) return;
  const {
    ensureContentFeatureOrWait,
    isRuntimeContextValid,
    safeSendRuntimeMessage,
  } = await load('shared/feature_gate.js');
  await ensureContentFeatureOrWait({
    featureKey: protocolMod.FEATURE_KEYS.DATA_ANALYTICS,
    hostId: 'pdd-ext-promo-bar',
  });
  const platformMeta = getPromoPlatform(platform);
  const SPEC_KEY = `promoLastSpec:${platform}`;
  const CAPTURE_KEY = `promoCaptureEnabled:${platform}`;
  const TAG = '__pddExtPromo';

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

  function readCapturesFromMainWorld(timeoutMs = 1500) {
    return new Promise((resolve) => {
      const nonce = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
      const onMsg = (ev) => {
        if (ev.source !== window) return;
        const d = ev.data;
        if (d && d[TAG] === 'dump-response' && d.nonce === nonce) {
          cleanup();
          resolve(Array.isArray(d.captures) ? d.captures : []);
        }
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve([]);
      }, timeoutMs);
      function cleanup() {
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
      }
      window.addEventListener('message', onMsg);
      window.postMessage({ [TAG]: 'dump-request', nonce }, window.location.origin);
    });
  }

  const stored = await storageGet([shopStorageKey(platform), SPEC_KEY, CAPTURE_KEY, 'datasourceTargetHint']);
  const initialTargetHint = parseTargetHint(stored.datasourceTargetHint, `${platform}.promo`);
  const initialHintShop = findTargetHintShop(initialTargetHint, []);
  const shopOverride = initialHintShop
    ? { shop_name: initialHintShop.shop_name, shop_id: initialHintShop.shop_id }
    : stored[shopStorageKey(platform)] || null;
  if (initialHintShop) {
    storageSet({ [shopStorageKey(platform)]: shopOverride });
  }
  const initialShop = resolveShopContext({ override: shopOverride, detected: detectShopFromDom(document, platformMeta) });

  const ui = {
    shopEditing: !hasShopIdentity(initialShop),
    shopDraftName: initialShop.shop_name,
    shopDraftId: initialShop.shop_id,
    shopError: '',
    importFile: null, // { filename, fileBase64, contentType }
    importLoading: false,
    importError: '',
    importPreview: null,
    importResult: null,
    coverageStart: '',
    coverageEnd: '',
    targetHint: initialTargetHint,
    optionsExpanded: false,
    copiedRange: '',
  };

  function clearImportUi() {
    ui.importFile = null;
    ui.importPreview = null;
    ui.importResult = null;
    ui.importError = '';
    ui.coverageStart = '';
    ui.coverageEnd = '';
  }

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

  async function runFileImport({ dryRun }) {
    const st = collector.getState();
    if (!ui.importFile) return;
    if (!hasShopIdentity(st.shop)) {
      ui.importError = '请先确认或选择当前店铺后再导入报表';
      ui.shopEditing = true;
      bar.toggleDrawer(true, { userInitiated: true });
      render(st);
      return;
    }
    if (!dryRun && ui.coverageStart && ui.coverageEnd && ui.coverageStart > ui.coverageEnd) {
      ui.importError = '本文件覆盖开始日期不能晚于结束日期';
      render(st);
      return;
    }
    ui.importLoading = true;
    ui.importError = '';
    if (dryRun) ui.importResult = null;
    render(st);
    const resp = await sendMessage({
      type: MSG.PROMO_IMPORT_FILE,
      payload: {
        platform,
        fileBase64: ui.importFile.fileBase64,
        filename: ui.importFile.filename,
        contentType: ui.importFile.contentType,
        shop: { shop_id: st.shop.shop_id, shop_name: st.shop.shop_name },
        mode: st.mode,
        dry_run: Boolean(dryRun),
        page_url: window.location.href,
        ...(!dryRun && ui.coverageStart ? { coverage_start: ui.coverageStart } : {}),
        ...(!dryRun && ui.coverageEnd ? { coverage_end: ui.coverageEnd } : {}),
      },
    });
    ui.importLoading = false;
    if (!resp.ok) {
      ui.importError = `报表导入失败：${resp.error || '未知错误'}`;
      if (dryRun) ui.importPreview = null;
      bar.toggleDrawer(true, { userInitiated: true });
      render(collector.getState());
      return;
    }
    if (dryRun) {
      ui.importPreview = resp.data;
      ui.importResult = null;
      const inferred = resp.data?.inferred_coverage || resp.data?.rows_date_range || null;
      ui.coverageStart = inferred?.start || '';
      ui.coverageEnd = inferred?.end || '';
      bar.toggleDrawer(true, { userInitiated: true });
      render(collector.getState());
    } else {
      ui.importResult = resp.data;
      ui.importPreview = null;
      ui.importFile = null;
      const impRange = resp.data?.imported_date_range || null;
      if (ui.targetHint && impRange?.start && impRange?.end && impRange.start <= ui.targetHint.start && impRange.end >= ui.targetHint.end) {
        ui.targetHint = null;
        storageSet({ datasourceTargetHint: null });
      }
      ui.coverageStart = '';
      ui.coverageEnd = '';
      await collector.refreshPlan();
      render(collector.getState());
    }
  }

  async function handlePickReportFile(file) {
    if (!file) return;
    try {
      const fileBase64 = await readFileAsBase64(file);
      ui.importFile = { filename: file.name || 'promo_report.xlsx', fileBase64, contentType: file.type || '' };
      ui.importError = '';
      await runFileImport({ dryRun: true });
    } catch (err) {
      ui.importError = String(err?.message || err);
      bar.toggleDrawer(true, { userInitiated: true });
      render(collector.getState());
    }
  }

  let collector = null;
  const bar = createShadowBar({
    id: 'pdd-ext-promo-bar',
    title: '推广数据采集',
    drawerTitle: '推广采集引导与明细',
    defaultDrawerSize: 'wide',
    onDrawerChange: () => {
      if (collector) render(collector.getState());
    },
    onOpenSidePanel: () => void sendMessage({ type: MSG.OPEN_SIDE_PANEL }),
  });

  const extraStyle = document.createElement('style');
  extraStyle.textContent = `
    .pb-stack { display: flex; flex-direction: column; gap: 8px; }
    .pb-shop-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; border-radius: 9px; background: var(--sp-surface, #f5f5f7); border: 1px solid var(--sp-border-soft, #e8e8ed); }
    .pb-shop-info { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; }
    .pb-shop-name { font-weight: 600; color: var(--sp-fg, #1d1d1f); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pb-card { padding: 9px 11px; border-radius: 10px; border: 1px solid var(--sp-border-soft, #e8e8ed); background: var(--sp-bg, #ffffff); display: flex; flex-direction: column; gap: 6px; }
    .pb-card.tone-success { background: #f0fdf4; border-color: #bbf7d0; }
    .pb-card.tone-warn { background: #fffbeb; border-color: #fde68a; }
    .pb-card.tone-primary { background: #eff6ff; border-color: #bfdbfe; }
    .pb-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .pb-card-title { font-weight: 600; font-size: 12px; color: var(--sp-fg, #1d1d1f); }
    .pb-verdict { display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 999px; font-size: 12px; font-weight: 700; white-space: nowrap; }
    .pb-verdict.tone-success { background: #15803d; color: #ffffff; }
    .pb-verdict.tone-warn { background: #b45309; color: #ffffff; }
    .pb-verdict.tone-primary { background: #0071e3; color: #ffffff; }
    .pb-verdict.tone-neutral { background: #6e6e73; color: #ffffff; }
    .pb-action-main { font-size: 13px; font-weight: 600; color: var(--sp-fg, #1d1d1f); line-height: 1.4; }
    .pb-date-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 8px; border-radius: 7px; background: rgba(255, 255, 255, 0.85); border: 1px solid rgba(0, 0, 0, 0.08); }
    .pb-date-val { font-family: var(--sp-mono); font-size: 12px; font-weight: 600; color: var(--sp-fg, #1d1d1f); }
    .pb-pill { display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px; font-size: 12px; font-weight: 600; white-space: nowrap; flex-shrink: 0; }
    .pb-pill.tone-neutral { background: #f2f2f7; color: #424245; }
    .pb-pill.tone-success { background: #dcfce7; color: #15803d; }
    .pb-pill.tone-warn { background: #fef3c7; color: #b45309; }
    .pb-pill.tone-primary { background: #dbeafe; color: #1d4ed8; }
    .pb-bullets { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: #3a3a3c; line-height: 1.5; }
    .pb-bullet { display: flex; align-items: baseline; gap: 5px; flex-wrap: wrap; }
    .pb-bullet-label { font-weight: 600; color: #1d1d1f; flex-shrink: 0; }
    .pb-hint { font-size: 12px; color: var(--sp-muted, #6e6e73); line-height: 1.5; }
    .pb-ds-list { display: flex; flex-direction: column; gap: 6px; }
    .pb-ds-row { padding: 7px 9px; border-radius: 8px; border: 1px solid var(--sp-border-soft, #e8e8ed); background: var(--sp-surface-warm, #fbfbfd); display: flex; flex-direction: column; gap: 3px; }
    .pb-ds-row.is-clickable { cursor: pointer; transition: border-color 0.15s ease, background 0.15s ease; }
    .pb-ds-row.is-clickable:hover { border-color: #93c5fd; background: #f8fbff; }
    .pb-ds-row.is-active { border-color: #93c5fd; background: #f5f9ff; }
    .pb-ds-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .pb-ds-name { font-size: 12px; font-weight: 600; color: #1d1d1f; }
    .pb-ds-line { font-size: 12px; color: #424245; line-height: 1.45; }
    .pb-ds-line b { color: #1d1d1f; font-weight: 600; }
    .pb-ds-gap { font-size: 12px; color: #b45309; line-height: 1.45; }
    .pb-list { margin: 2px 0 0; padding-left: 18px; color: #424245; font-size: 12px; line-height: 1.6; }
    .pb-row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .pb-row-between { display: flex; gap: 8px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
    .pb-input { height: 26px; padding: 0 8px; border: 1px solid #d2d2d7; border-radius: 6px; font-size: 12px; min-width: 0; flex: 1 1 130px; }
    .pb-kv { font-size: 12px; color: #424245; line-height: 1.55; }
    .pb-kv b { color: #1d1d1f; }
    .pb-tag { display: inline-block; padding: 0 6px; margin: 1px 3px 1px 0; border-radius: 4px; background: #f2f2f7; font-size: 12px; font-family: var(--sp-mono); }
    .pb-tag.miss { background: #fef3c7; color: #b45309; }
    .pb-tag.stale { background: #dbeafe; color: #1d4ed8; }
    .pb-tag.ok { background: #dcfce7; color: #15803d; }
    .pb-drop { border: 1px dashed rgba(0, 113, 227, 0.45); border-radius: 10px; padding: 9px 11px; background: rgba(0, 113, 227, 0.04); display: flex; flex-direction: column; gap: 5px; transition: border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease; }
    .pb-drop.is-dragover { border-style: solid; border-color: var(--sp-primary, #0071e3); background: rgba(0, 113, 227, 0.10); box-shadow: 0 0 0 2px rgba(0, 113, 227, 0.16); }
    .pb-result { padding: 8px 10px; border-radius: 9px; border: 1px solid var(--sp-border-soft, #e8e8ed); display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
    .pb-result.tone-success { background: #f0fdf4; border-color: #bbf7d0; color: #166534; }
    .pb-result.tone-primary { background: #eff6ff; border-color: #bfdbfe; color: #1e3a8a; }
    .pb-fold-btn { appearance: none; border: 1px solid var(--sp-border-soft, #e8e8ed); background: var(--sp-surface-warm, #fbfbfd); color: #424245; border-radius: 8px; width: 100%; padding: 6px 10px; font-size: 12px; font-weight: 600; font-family: var(--sp-font); cursor: pointer; display: flex; align-items: center; justify-content: space-between; text-align: left; }
    .pb-fold-btn:hover { background: var(--sp-surface, #f5f5f7); color: #1d1d1f; }
    .pb-fold-body { padding: 7px 10px; border: 1px solid var(--sp-border-soft, #e8e8ed); border-top: none; border-radius: 0 0 8px 8px; background: #ffffff; display: flex; flex-direction: column; gap: 6px; }
    .pb-fold-btn.is-open { border-radius: 8px 8px 0 0; }
    .pb-flow { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 2px; }
    .pb-flow-step { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; border: 1px solid #e5e7eb; background: #f9fafb; color: #52525b; white-space: nowrap; }
    .pb-flow-step.is-done { background: #ecfdf5; border-color: #bbf7d0; color: #15803d; }
    .pb-flow-step.is-current { background: #0071e3; border-color: #0071e3; color: #ffffff; }
    .pb-flow-step.is-idle { background: #f3f4f6; color: #52525b; }
    .pb-flow-arrow { color: #9ca3af; font-size: 12px; padding: 0 2px; }
    .pb-flow-now { font-size: 12px; color: #1d1d1f; line-height: 1.5; }
    .pb-flow-now b { color: #0071e3; }
    .pb-flow-stack { display: flex; flex-direction: column; gap: 3px; }
    .pb-mini-btn { appearance: none; border: 1px solid var(--sp-border, #d2d2d7); background: #ffffff; color: #1d1d1f; border-radius: 6px; min-height: 24px; height: 24px; padding: 0 7px; font-size: 12px; font-weight: 600; font-family: var(--sp-font); cursor: pointer; white-space: nowrap; }
    .pb-mini-btn:hover { background: var(--sp-surface, #f5f5f7); }
    button.sb-badge { min-height: 24px; cursor: pointer; }
    .pb-table-wrap { width: 100%; overflow-x: auto; }
    .pb-table { border-collapse: collapse; width: 100%; font-size: 12px; }
    .pb-table th, .pb-table td { border-bottom: 1px solid #eee; padding: 2px 4px; text-align: left; white-space: nowrap; }
  `;
  bar.shadow.append(extraStyle);

  collector = createPromoCollector({
    platform,
    sendMessage,
    readPage: () => ({
      url: window.location.href,
      title: document.title,
      table: findBestTable(document, platformMeta.tableSelectors),
    }),
    readCaptures: () => readCapturesFromMainWorld(),
    onStateChange: render,
    initialShop,
    initialSpecId: stored[SPEC_KEY] || '',
  });

  async function enableCapture(enabled) {
    if (enabled) {
      const resp = await sendMessage({ type: MSG.PROMO_INJECT_CAPTURE });
      if (!resp.ok) {
        bar.setLiveTicker(`开启接口捕获失败：${resp.error}`, 'danger');
        collector.setCaptureEnabled(false);
        return;
      }
      bar.setLiveTicker('已开启接口被动捕获：请在页面上翻页或重新查询一次后再采集', 'primary');
    }
    collector.setCaptureEnabled(enabled);
    storageSet({ [CAPTURE_KEY]: Boolean(enabled) });
  }

  // ---- 被动风控哨兵 ----
  const sentinel = startRiskSentinel({
    onRiskHit: (hit) => {
      collector.block(hit.reason);
      void sendMessage({
        type: MSG.RISK_TRIGGER_BREAK,
        payload: { shopKey: PROMO_RISK_SHOP_KEY(platform), platform, reason: hit.reason, source: 'promo_bar' },
      });
      bar.toggleDrawer(true, { force: true });
    },
  });
  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (d && d[TAG] === 'risk') sentinel.reportHttpResponse(Number(d.status) || 0, String(d.url || ''), String(d.snippet || ''));
  });

  // ---- 渲染 ----
  function renderSpecSelect(state) {
    const specs = listPromoSpecs(platform);
    const activeSpec = specs.find((s) => s.id === state.specId);
    return el(
      'select',
      {
        className: 'sb-select',
        'aria-label': '报表类型',
        title: activeSpec ? `${activeSpec.label}（采集时会按表头自动校正）` : '当前采集的报表类型（采集时会按表头自动校正）',
        onChange: (e) => {
          storageSet({ [SPEC_KEY]: e.target.value });
          void collector.setSpec(e.target.value, { manual: true });
        },
      },
      ...specs.map((s) =>
        el('option', { value: s.id, title: s.label, selected: s.id === state.specId }, s.label),
      ),
    );
  }

  function renderShopChip(state) {
    const has = hasShopIdentity(state.shop);
    const label = has ? state.shop.shop_name || state.shop.shop_id : '未识别店铺';
    const srcLabel = { manual: '手动', dom: '自动识别', none: '' }[state.shop.source] || '';
    return el(
      'button',
      {
        type: 'button',
        className: `sb-badge tone-${has ? 'success' : 'warn'}`,
        title: has ? `店铺：${label}（${srcLabel}）· 点击修改` : '请点击确认当前店铺，采集资料按店铺分别存放',
        onClick: () => {
          ui.shopEditing = true;
          bar.toggleDrawer(true, { userInitiated: true });
          render(collector.getState());
        },
      },
      `店铺：${label}`,
    );
  }

  function renderShopEditor(state) {
    const knownShops = Array.isArray(state.plan?.shops) ? state.plan.shops : [];
    const shopPicker = knownShops.length
      ? el(
          'select',
          {
            className: 'sb-select',
            'aria-label': '切换已有店铺',
            title: state.shop?.shop_name || state.shop?.shop_id || '切换已有店铺',
            onChange: (e) => {
              const picked = knownShops.find((s) => s.shop_key === e.target.value);
              if (!picked) return;
              const shop = { shop_name: picked.shop_name || '', shop_id: picked.shop_id || '' };
              ui.shopDraftName = shop.shop_name;
              ui.shopDraftId = shop.shop_id;
              ui.shopError = '';
              ui.shopEditing = false;
              clearImportUi();
              storageSet({ [shopStorageKey(platform)]: shop });
              void collector.setShop({ ...shop, source: 'manual' });
            },
          },
          el('option', { value: '' }, '快速切换已登记店铺…'),
          ...knownShops.map((s) => {
            const matched =
              (state.shop.shop_id && s.shop_id && s.shop_id === state.shop.shop_id) ||
              (!state.shop.shop_id && s.shop_name && s.shop_name === state.shop.shop_name);
            return el('option', { value: s.shop_key, selected: Boolean(matched) }, s.shop_name || s.shop_id || s.shop_key);
          }),
        )
      : null;
    const nameInput = el('input', {
      className: 'pb-input',
      placeholder: '店铺名称（必填其一）',
      value: ui.shopDraftName || '',
      onInput: (e) => {
        ui.shopDraftName = e.target.value;
        if (ui.shopError) ui.shopError = '';
      },
    });
    const idInput = el('input', {
      className: 'pb-input',
      placeholder: '店铺 ID（可选）',
      value: ui.shopDraftId || '',
      onInput: (e) => {
        ui.shopDraftId = e.target.value;
        if (ui.shopError) ui.shopError = '';
      },
    });
    return el(
      'div',
      { className: 'pb-card tone-warn' },
      el(
        'div',
        { className: 'pb-card-head' },
        el('span', { className: 'pb-card-title' }, '确认或切换当前店铺'),
        hasShopIdentity(state.shop)
          ? el(
              'button',
              {
                type: 'button',
                className: 'pb-mini-btn',
                onClick: () => {
                  ui.shopError = '';
                  ui.shopEditing = false;
                  render(state);
                },
              },
              '收起',
            )
          : null,
      ),
      state.buffer.length && !hasShopIdentity(state.shop)
        ? el('div', { className: 'pb-hint' }, `已暂存本页 ${state.buffer.length} 行数据，保存店铺后将自动试算并启用「确认入库」。`)
        : null,
      ui.shopError ? el('div', { className: 'sb-banner-warn' }, ui.shopError) : null,
      shopPicker ? el('div', { className: 'pb-row' }, shopPicker) : null,
      el('div', { className: 'pb-row' }, nameInput, idInput),
      el(
        'div',
        { className: 'pb-row' },
        el(
          'button',
          {
            type: 'button',
            className: 'sb-btn sb-btn-primary',
            onClick: () => {
              const shop = { shop_name: String(ui.shopDraftName || '').trim(), shop_id: String(ui.shopDraftId || '').trim() };
              if (!hasShopIdentity(shop)) {
                ui.shopError = '请至少填写店铺名称或店铺 ID';
                bar.setLiveTicker(ui.shopError, 'warn');
                render(collector.getState());
                return;
              }
              ui.shopError = '';
              storageSet({ [shopStorageKey(platform)]: shop });
              ui.shopEditing = false;
              clearImportUi();
              void collector.setShop({ ...shop, source: 'manual' });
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
              storageSet({ [shopStorageKey(platform)]: null });
              const detected = detectShopFromDom(document, platformMeta);
              ui.shopDraftName = detected.shop_name;
              ui.shopDraftId = detected.shop_id;
              ui.shopError = hasShopIdentity(detected) ? '' : '当前页面未自动识别到店铺名，请手动填写后保存';
              ui.shopEditing = !hasShopIdentity(detected);
              clearImportUi();
              void collector.setShop(detected);
            },
          },
          '改用页面自动识别',
        ),
      ),
    );
  }

  function getPlanDatasets(state) {
    if (Array.isArray(state.plan?.datasets) && state.plan.datasets.length) return state.plan.datasets;
    if (state.plan?.scope) {
      return [
        {
          dataset: state.plan.dataset || {
            dataset_id: state.specId,
            label: state.spec?.label || state.specId,
            entity_kind: state.spec?.entityKind || 'account',
          },
          scope: state.plan.scope,
          coverage: state.plan.coverage || {},
        },
      ];
    }
    return [];
  }

  function applyTargetHintShop(hint, knownShops = []) {
    const targetShop = findTargetHintShop(hint, knownShops);
    if (!targetShop || !hasShopIdentity(targetShop)) return false;
    const cur = collector.getState().shop;
    if (cur.shop_name === targetShop.shop_name && cur.shop_id === targetShop.shop_id) return false;
    const saved = { shop_name: targetShop.shop_name, shop_id: targetShop.shop_id };
    ui.shopDraftName = saved.shop_name;
    ui.shopDraftId = saved.shop_id;
    ui.shopError = '';
    ui.shopEditing = false;
    clearImportUi();
    storageSet({ [shopStorageKey(platform)]: saved });
    void collector.setShop({ ...saved, source: 'manual' });
    return true;
  }

  function renderSplitShopWarningCard(state) {
    const warn = findSplitShopWarning({
      shop: state.shop,
      shopKnown: state.plan?.shop_known,
      knownShops: state.plan?.shops,
    });
    if (!warn) return null;
    const existingNames = warn.knownShops.map((s) => s.shop_name || s.shop_id || s.shop_key).slice(0, 3).join('、');
    const single = warn.knownShops.length === 1 ? warn.knownShops[0] : null;
    return el(
      'div',
      { className: 'pb-card tone-warn' },
      el('div', { className: 'pb-card-title' }, '提醒：检测到新店铺名称，注意避免重复建店'),
      el(
        'div',
        { className: 'pb-hint' },
        `当前页识别为「${warn.detectedLabel}」（尚未建店），但资料库已有同平台店铺（${existingNames}）。若为同一家店，请先归属到已有店铺，避免推广与订单数据分裂。`,
      ),
      el(
        'div',
        { className: 'pb-row' },
        single
          ? el(
              'button',
              {
                type: 'button',
                className: 'sb-btn sb-btn-primary',
                onClick: () => {
                  const picked = { shop_name: single.shop_name || '', shop_id: single.shop_id || '' };
                  ui.shopDraftName = picked.shop_name;
                  ui.shopDraftId = picked.shop_id;
                  ui.shopError = '';
                  ui.shopEditing = false;
                  clearImportUi();
                  storageSet({ [shopStorageKey(platform)]: picked });
                  void collector.setShop({ ...picked, source: 'manual' });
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
                  ui.shopEditing = true;
                  render(state);
                },
              },
              '选择已有店铺',
            ),
      ),
    );
  }

  function renderShopBar(state) {
    const has = hasShopIdentity(state.shop);
    const label = has ? state.shop.shop_name || state.shop.shop_id : '未识别店铺';
    const srcLabel = { manual: '手动确认', dom: '自动识别', none: '请先确认' }[state.shop.source] || '';
    return el(
      'div',
      { className: 'pb-shop-bar' },
      el(
        'div',
        { className: 'pb-shop-info' },
        el('span', { className: 'pb-hint' }, '当前店铺'),
        el('span', { className: 'pb-shop-name', title: label }, label),
        srcLabel ? el('span', { className: `pb-pill tone-${has ? 'neutral' : 'warn'}` }, srcLabel) : null,
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'pb-mini-btn',
          onClick: () => {
            ui.shopEditing = !ui.shopEditing;
            render(state);
          },
        },
        ui.shopEditing ? '完成' : '切换店铺',
      ),
    );
  }

  function rangeTags(ranges, cls, limit = 6) {
    const list = Array.isArray(ranges) ? ranges : [];
    const shown = list.slice(0, limit).map((r) => el('span', { className: `pb-tag ${cls}` }, formatRange(r)));
    if (list.length > limit) shown.push(el('span', { className: 'pb-hint' }, `等 ${list.length} 段`));
    return shown;
  }

  function renderNeedCard(state, action) {
    if (!state.plan?.scope) {
      return el(
        'div',
        { className: 'pb-card' },
        el('div', { className: 'pb-card-title' }, '本次需要什么'),
        el('div', { className: 'pb-hint' }, state.planLoading ? '正在根据资料库计算覆盖与缺口…' : '等待计算采集范围'),
      );
    }

    const bullets = [];
    if (action.targetText) {
      bullets.push(el('div', { className: 'pb-bullet' }, el('span', { className: 'pb-hint' }, action.targetText)));
    }
    if (action.missingDays > 0) {
      bullets.push(
        el(
          'div',
          { className: 'pb-bullet' },
          el('span', { className: 'pb-bullet-label' }, `缺失 ${action.missingDays} 天：`),
          ...rangeTags(action.missingRanges, 'miss'),
        ),
      );
    }
    if (action.staleDays > 0) {
      bullets.push(
        el(
          'div',
          { className: 'pb-bullet' },
          el(
            'span',
            { className: 'pb-bullet-label' },
            `待刷新 ${action.staleDays} 天${action.settleDays ? `（${action.settleDays}天内未结算）` : ''}：`,
          ),
          ...rangeTags(action.staleRanges, 'stale'),
        ),
      );
      if (action.missingDays === 0) {
        bullets.push(
          el(
            'div',
            { className: 'pb-hint' },
            '• 上述日期资料库中已有数据，仅处于结算期内可按需导出更新；不刷新也可直接回工作台分析。',
          ),
        );
      }
    }
    if (action.settledInRecommended > 0) {
      bullets.push(
        el('div', { className: 'pb-hint' }, `• 区间内含 ${action.settledInRecommended} 天已结算数据，导入时自动跳过，不会重复写入`),
      );
    }
    if (!action.copyDateText && action.freshUnsettledDays > 0) {
      bullets.push(
        el(
          'div',
          { className: 'pb-bullet' },
          el('span', { className: 'pb-bullet-label' }, '结算期说明：'),
          ...rangeTags(action.freshUnsettledRanges, 'ok'),
          el(
            'span',
            { className: 'pb-hint' },
            `今日已更新（${action.freshUnsettledDays} 天仍在 ${action.settleDays} 天结算期内，${platformMeta.importRecommended ? '明天起可再导出刷新' : '明天起可再采集刷新'}）`,
          ),
        ),
      );
    }
    if (action.backfillHint) {
      bullets.push(
        el(
          'div',
          { className: 'pb-bullet' },
          el('span', { className: 'pb-bullet-label' }, '可选补历史：'),
          el('span', { className: 'pb-hint' }, action.backfillHint),
        ),
      );
    }
    if (action.availableLagDays > 1 && action.latestAvailableDate) {
      bullets.push(
        el(
          'div',
          { className: 'pb-hint' },
          `• 平台出数说明：最新可采至 ${action.latestAvailableDate}，更近日期暂采不到属正常现象`,
        ),
      );
    }
    if (action.otherDatasetsNote) {
      bullets.push(el('div', { className: 'pb-hint' }, `• ${action.otherDatasetsNote}`));
      const switchableOthers = !platformMeta.importRecommended
        ? getPlanDatasets(state).filter(
            (d) => d?.dataset?.dataset_id && d.dataset.dataset_id !== state.specId && Boolean(d?.scope?.recommended),
          )
        : [];
      if (switchableOthers.length) {
        bullets.push(
          el(
            'div',
            { className: 'pb-row' },
            ...switchableOthers.map((d) =>
              el(
                'button',
                {
                  type: 'button',
                  className: 'pb-mini-btn',
                  onClick: () => {
                    storageSet({ [SPEC_KEY]: d.dataset.dataset_id });
                    void collector.setSpec(d.dataset.dataset_id, { manual: true });
                  },
                },
                `切到「${d.dataset.label}」`,
              ),
            ),
          ),
        );
      }
    }

    return el(
      'div',
      { className: `pb-card tone-${action.tone}` },
      el(
        'div',
        { className: 'pb-card-head' },
        el('span', { className: `pb-verdict tone-${action.tone}` }, action.verdictText || (action.needsCollect ? '● 需要采集' : '✓ 无需采集 · 已完成')),
        el('span', { className: `pb-pill tone-${action.tone}` }, action.badgeText),
      ),
      el('div', { className: 'pb-action-main' }, action.headline),
      action.copyDateText
        ? el(
            'div',
            { className: 'pb-date-bar' },
            el('span', { className: 'pb-date-val' }, action.copyDateText),
            el(
              'button',
              {
                type: 'button',
                className: 'pb-mini-btn',
                onClick: () => {
                  try {
                    void navigator.clipboard?.writeText(action.copyDateText);
                  } catch {
                    // ignore
                  }
                  ui.copiedRange = action.copyDateText;
                  render(collector.getState());
                  setTimeout(() => {
                    if (ui.copiedRange === action.copyDateText) {
                      ui.copiedRange = '';
                      render(collector.getState());
                    }
                  }, 1500);
                },
              },
              ui.copiedRange === action.copyDateText ? '已复制' : '复制日期',
            ),
          )
        : null,
      bullets.length ? el('div', { className: 'pb-bullets' }, ...bullets) : null,
    );
  }

  function renderInventoryCard(state, datasets) {
    if (!datasets.length) return null;
    const today = state.plan?.today || state.plan?.scope?.today || '';
    const canSwitch = !platformMeta.importRecommended && datasets.length > 1;
    const rows = datasets.map((item) => {
      const v = buildDatasetStatusView(item, { today });
      const isActive = v.datasetId === state.specId;
      const showPerTableNeed = v.need.hasAction && (!platformMeta.importRecommended || datasets.length === 1);
      const activateRow = () => {
        if (canSwitch && !isActive) {
          void collector.setSpec(v.datasetId, { manual: true });
        }
      };
      return el(
        'div',
        {
          className: `pb-ds-row${canSwitch ? ' is-clickable' : ''}${canSwitch && isActive ? ' is-active' : ''}`,
          role: canSwitch ? 'button' : undefined,
          tabindex: canSwitch ? 0 : undefined,
          title: canSwitch ? '点击切换到该报表' : '',
          onClick: canSwitch && !isActive ? activateRow : undefined,
          onKeydown: canSwitch
            ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  activateRow();
                }
              }
            : undefined,
        },
        el(
          'div',
          { className: 'pb-ds-head' },
          el('span', { className: 'pb-ds-name' }, canSwitch && isActive ? `${v.label}（当前）` : v.label),
          el('span', { className: `pb-pill tone-${v.pill.tone}` }, v.pill.text),
        ),
        el('div', { className: 'pb-ds-line' }, el('b', null, '已有：'), v.have.headline),
        v.have.hasData ? el('div', { className: 'pb-hint' }, v.have.breakdown) : null,
        v.have.gapsText ? el('div', { className: 'pb-ds-gap' }, v.have.gapsText) : null,
        showPerTableNeed ? el('div', { className: 'pb-ds-line' }, el('b', null, '需要：'), `建议 ${v.need.recommendedText}`) : null,
      );
    });

    return el(
      'div',
      { className: 'pb-card' },
      el(
        'div',
        { className: 'pb-card-head' },
        el('span', { className: 'pb-card-title' }, '资料库已有明细'),
        el('span', { className: 'pb-hint' }, `共 ${datasets.length} 张表`),
      ),
      el('div', { className: 'pb-ds-list' }, ...rows),
    );
  }

  function renderTargetHintCard(state) {
    const h = ui.targetHint;
    if (!h?.start || !h?.end) return null;
    const rangeText = `${h.start} ~ ${h.end}`;
    const targetShop = findTargetHintShop(h, state.plan?.shops || []);
    const targetShopLabel = targetShop?.shop_name || targetShop?.shop_id || '';
    return el(
      'div',
      { className: 'pb-card tone-warn' },
      el(
        'div',
        { className: 'pb-card-head' },
        el('span', { className: 'pb-verdict tone-warn' }, '工作台指定补采目标'),
        el(
          'button',
          {
            type: 'button',
            className: 'pb-mini-btn',
            onClick: () => {
              ui.targetHint = null;
              storageSet({ datasourceTargetHint: null });
              render(state);
            },
          },
          '清除目标',
        ),
      ),
      targetShopLabel
        ? el('div', { className: 'pb-hint' }, `目标店铺：${targetShopLabel}（已自动与当前采集条对齐）`)
        : null,
      el('div', { className: 'pb-action-main' }, `请在页面将日期改为 ${rangeText} 并导出「分天数据」`),
      el(
        'div',
        { className: 'pb-date-bar' },
        el('span', { className: 'pb-date-val' }, rangeText),
        el(
          'button',
          {
            type: 'button',
            className: 'pb-mini-btn',
            onClick: () => {
              try {
                void navigator.clipboard?.writeText(rangeText);
              } catch {
                // ignore
              }
              ui.copiedRange = rangeText;
              render(state);
              setTimeout(() => {
                if (ui.copiedRange === rangeText) {
                  ui.copiedRange = '';
                  render(state);
                }
              }, 1500);
            },
          },
          ui.copiedRange === rangeText ? '已复制' : '复制日期',
        ),
      ),
      el('div', { className: 'pb-hint' }, '导入时勾选或核对下方「本文件覆盖日期」，即使部分日期 0 消耗也会自动标记为已采。'),
    );
  }

  function renderFileImportSection(state, action) {
    const pv = ui.importPreview;
    const res = ui.importResult;
    const fileInput = el('input', {
      type: 'file',
      accept: '.xlsx,.csv',
      style: { display: 'none' },
      onChange: (e) => {
        const f = e.target?.files?.[0];
        if (f) void handlePickReportFile(f);
        if (e.target) e.target.value = '';
      },
    });
    let dragDepth = 0;
    const dropBox = el(
      'div',
      {
        className: 'pb-drop',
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
          if (f) void handlePickReportFile(f);
        },
      },
      fileInput,
      el(
        'div',
        { className: 'pb-row-between' },
        el('span', { className: 'pb-card-title' }, '导入官方报表 (.xlsx / .csv，支持拖放)'),
        el(
          'button',
          {
            type: 'button',
            className: pv ? 'sb-btn' : 'sb-btn sb-btn-primary',
            disabled: ui.importLoading,
            onClick: () => fileInput.click(),
          },
          ui.importLoading ? '解析中…' : '选择文件',
        ),
      ),
      el(
        'div',
        { className: 'pb-hint' },
        platformMeta.importRecommended
          ? '拖入「报表下载」导出的分天 .xlsx，自动拆分试算并入库「汇总 + 商品分日」两张表。'
          : '可直接拖入平台导出的分天 .xlsx / .csv 文件，试算确认后入库。',
      ),
    );

    let detail = null;
    if (ui.importError) {
      detail = el('div', { className: 'sb-banner-danger' }, ui.importError);
    } else if (res) {
      const t = res.totals || {};
      const impRange = res.imported_date_range || res.rows_date_range || null;
      const impSpan = impRange?.start && impRange?.end ? `${impRange.start} ~ ${impRange.end}` : '';
      const stillStale = action?.staleDays > 0 && action?.missingDays === 0;
      const staleSpan = (action?.staleRanges || []).map((r) => formatRange(r)).join('、');
      detail = el(
        'div',
        { className: 'pb-result tone-success' },
        el(
          'div',
          { className: 'pb-row-between' },
          el(
            'b',
            null,
            `✓ 报表入库完成：新增 ${t.inserted ?? 0} 行 · 更新 ${t.updated ?? 0} 行 · 跳过已结算 ${t.skipped_settled ?? 0} 行`,
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'pb-mini-btn',
              title: '关闭提示',
              onClick: () => {
                ui.importResult = null;
                render(state);
              },
            },
            '关闭',
          ),
        ),
        impSpan ? el('div', { className: 'pb-hint' }, `本次导入覆盖日期：${impSpan}（工作台已自动同步刷新）`) : null,
        stillStale && staleSpan
          ? el(
              'div',
              { className: 'pb-hint' },
              `说明：${staleSpan} 不在本次导出区间内，仍显示「待刷新」仅表示处于 ${action.settleDays || 15} 天结算期内可按需刷新，不影响回工作台直接分析。`,
            )
          : null,
        ...(res.sheets || []).map((s) =>
          el(
            'div',
            { className: 'pb-hint' },
            `• ${s.dataset_label}：新增 ${s.summary?.inserted ?? 0} 行 · 更新 ${s.summary?.updated ?? 0} 行`,
          ),
        ),
      );
    } else if (pv) {
      const t = pv.totals || {};
      const canConfirm = Boolean(t.accepted) || Boolean(ui.coverageStart && ui.coverageEnd);
      detail = el(
        'div',
        { className: 'pb-result tone-primary' },
        el(
          'b',
          null,
          `入库试算${pv.filename ? `（${pv.filename}）` : ''}：将新增 ${t.would_insert ?? 0} · 更新 ${t.would_update ?? 0} · 跳过已结算 ${t.skipped_settled ?? 0}`,
        ),
        pv.shop_known ? null : el('div', { className: 'sb-banner-warn' }, `首次导入该店铺：将新建目录「${pv.shop?.dir_name || ''}」`),
        ...(pv.sheets || []).map((s) =>
          el(
            'div',
            { className: 'pb-hint' },
            `• ${s.dataset_label}：新增 ${s.summary?.would_insert ?? 0} · 更新 ${s.summary?.would_update ?? 0} · 跳过 ${s.summary?.skipped_settled ?? 0}（识别 ${Object.keys(s.mapped_metrics || {}).length} 项指标）`,
          ),
        ),
        el(
          'div',
          { className: 'pb-row' },
          el('span', { className: 'pb-hint' }, '本文件覆盖日期（用于标记 0 消耗日已采）：'),
          el('input', {
            type: 'date',
            className: 'pb-input',
            'aria-label': '推广覆盖开始日期',
            value: ui.coverageStart || '',
            disabled: ui.importLoading,
            onChange: (e) => {
              ui.coverageStart = e.target.value;
              render(state);
            },
          }),
          el('span', { className: 'pb-hint' }, '~'),
          el('input', {
            type: 'date',
            className: 'pb-input',
            'aria-label': '推广覆盖结束日期',
            value: ui.coverageEnd || '',
            disabled: ui.importLoading,
            onChange: (e) => {
              ui.coverageEnd = e.target.value;
              render(state);
            },
          }),
        ),
        el(
          'div',
          { className: 'pb-row' },
          el(
            'button',
            {
              type: 'button',
              className: 'sb-btn sb-btn-success',
              disabled: ui.importLoading || !canConfirm,
              onClick: () => void runFileImport({ dryRun: false }),
            },
            ui.importLoading ? '入库中…' : t.accepted ? `确认入库 ${t.accepted} 行` : '确认记录覆盖',
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'sb-btn sb-btn-ghost',
              disabled: ui.importLoading,
              onClick: () => {
                clearImportUi();
                render(state);
              },
            },
            '取消',
          ),
        ),
      );
    }

    return el('div', { className: 'pb-stack' }, dropBox, detail);
  }

  function renderBufferAndExtractCard(state) {
    const pv = state.preview;
    const res = state.result;
    const ex = state.lastExtract;
    const hasBuffer = state.buffer.length > 0;
    if (!hasBuffer && !pv && !res && !ex) return null;

    const nodes = [];
    if (hasBuffer && state.progress?.needed) {
      nodes.push(
        el(
          'div',
          { className: 'pb-kv' },
          el('b', null, `暂存覆盖进度：${state.progress.covered}/${state.progress.needed} 个需采日期`),
          state.progress.remaining.length
            ? `（仍待补 ${state.progress.remaining.slice(0, 6).map(shortDate).join('、')}${state.progress.remaining.length > 6 ? '…' : ''}）`
            : '（已覆盖全部需采日期）',
        ),
      );
    }

    if (res) {
      nodes.push(
        el(
          'div',
          { className: 'pb-result tone-success' },
          el(
            'b',
            null,
            `✓ 页面采集入库完成：新增 ${res.inserted} 行 · 更新 ${res.updated} 行 · 跳过已结算 ${res.skipped_settled} 行${res.rejected_count ? ` · 无效 ${res.rejected_count} 行` : ''}`,
          ),
          res.snapshot_ref ? el('div', { className: 'pb-hint sb-mono' }, `已存放：${res.snapshot_ref}`) : null,
        ),
      );
    } else if (pv) {
      const sample = state.buffer.slice(0, 8);
      const metricKeys = Object.keys(state.lastExtract?.mappedMetrics || {}).slice(0, 5);
      nodes.push(
        el(
          'div',
          { className: 'pb-kv' },
          el('b', null, `入库试算（${state.mode === 'overwrite' ? '覆盖模式' : '增量模式'}）：将新增 ${pv.would_insert} · 更新 ${pv.would_update}`),
          ` · 跳过已结算 ${pv.skipped_settled}`,
          pv.rejected_future ? ` · 未来日期 ${pv.rejected_future}` : '',
          pv.rejected_count ? ` · 无效 ${pv.rejected_count}` : '',
        ),
      );
      if (!pv.shop_known) {
        nodes.push(el('div', { className: 'sb-banner-warn' }, `首次采集该店铺：将新建目录「${pv.shop?.dir_name || ''}」`));
      }
      if (sample.length) {
        nodes.push(
          el(
            'div',
            { className: 'pb-table-wrap' },
            el(
              'table',
              { className: 'pb-table' },
              el(
                'tr',
                null,
                el('th', null, '日期'),
                state.spec?.entityKind !== 'account' ? el('th', null, '对象') : null,
                ...metricKeys.map((k) => el('th', null, PROMO_METRIC_LABELS[k] || k)),
              ),
              ...sample.map((r) =>
                el(
                  'tr',
                  null,
                  el('td', null, r.stat_date),
                  state.spec?.entityKind !== 'account'
                    ? el('td', { title: r.entity_name || r.entity_id || '' }, (r.entity_name || r.entity_id || '').slice(0, 18))
                    : null,
                  ...metricKeys.map((k) => el('td', null, r.metrics?.[k] ?? '')),
                ),
              ),
            ),
          ),
        );
      }
    }

    if (ex) {
      const mapped = Object.entries(ex.mappedMetrics || {}).map(([k, h]) => `${PROMO_METRIC_LABELS[k] || k}←${h}`);
      const repeatNote =
        ex.rowCount > 0 && (ex.added ?? 0) === 0 && state.captureCount > 1
          ? '（本页数据已在暂存区，如需更多请翻页后再点）'
          : '';
      nodes.push(
        el(
          'div',
          { className: 'pb-hint' },
          `最近读取（${ex.strategy === 'network_json' ? '接口捕获' : '页面表格'}）：本页 ${ex.rowCount} 行，新增暂存 ${ex.added ?? 0} 行${ex.skippedRows ? `，跳过汇总/空行 ${ex.skippedRows}` : ''}${repeatNote}`,
        ),
      );
      if (mapped.length) nodes.push(el('div', { className: 'pb-hint' }, `已识别指标：${mapped.join('，')}`));
      if (ex.unmappedHeaders?.length) {
        nodes.push(el('div', { className: 'pb-hint' }, `原样留存列：${ex.unmappedHeaders.slice(0, 12).join('、')}`));
      }
      for (const w of ex.warnings || []) nodes.push(el('div', { className: 'sb-banner-warn' }, w));
    }

    return el(
      'div',
      { className: 'pb-card' },
      el('div', { className: 'pb-card-title' }, '页面采集暂存与试算'),
      ...nodes,
    );
  }

  function renderFlowCard(state, action) {
    const flow = buildPromoFlow(platform);
    if (!flow.length) return null;
    const { steps, allIdle } = computeFlowState(flow, {
      onEntryPage: isPromoEntryPage(platform, window.location.href),
      hasPreview: Boolean(ui.importPreview || state.preview),
      hasResult: Boolean(ui.importResult || state.result),
      needsCollect: Boolean(action.needsCollect || ui.targetHint),
    });
    const ICON = { done: '✓', current: '●', todo: '', idle: '' };
    const chain = [];
    steps.forEach((s, i) => {
      if (i > 0) chain.push(el('span', { className: 'pb-flow-arrow' }, '→'));
      chain.push(
        el(
          'span',
          { className: `pb-flow-step is-${s.status}`, title: s.detail },
          `${ICON[s.status] ? `${ICON[s.status]} ` : ''}${i + 1} ${s.title}`,
        ),
      );
    });
    const current = steps.filter((s) => s.status === 'current');
    let nowLine;
    if (allIdle) {
      nowLine = el(
        'div',
        { className: 'pb-hint' },
        action.otherDatasetsNote
          ? '当前报表已完成；上方还有其他待采报表，切换报表后按以上流程继续采集'
          : '今日无需采集，以上流程在需要采集时再按顺序执行',
      );
    } else if (steps.every((s) => s.status === 'done')) {
      nowLine = el('div', { className: 'pb-flow-now' }, el('b', null, '✓ 本次采集已完成'));
    } else {
      nowLine = el(
        'div',
        { className: 'pb-flow-stack' },
        ...current.map((s) =>
          el('div', { className: 'pb-flow-now' }, el('b', null, `${steps.indexOf(s) + 1} ${s.title}：`), s.detail),
        ),
      );
    }
    return el(
      'div',
      { className: 'pb-card' },
      el(
        'div',
        { className: 'pb-card-head' },
        el('span', { className: 'pb-card-title' }, '采集流程'),
        el('span', { className: 'pb-hint' }, platformMeta.loginHint),
      ),
      el('div', { className: 'pb-flow' }, ...chain),
      nowLine,
    );
  }

  function renderOptionsFold(state) {
    const expanded = ui.optionsExpanded || Boolean(state.needDate);
    return el(
      'div',
      null,
      el(
        'button',
        {
          type: 'button',
          className: `pb-fold-btn${expanded ? ' is-open' : ''}`,
          'aria-expanded': expanded ? 'true' : 'false',
          onClick: () => {
            ui.optionsExpanded = !expanded;
            render(state);
          },
        },
        el('span', null, `${expanded ? '▾' : '▸'} 高级选项`),
        el(
          'span',
          { className: 'pb-hint' },
          state.mode === 'overwrite' ? '已开覆盖模式' : state.captureEnabled ? '已开接口捕获' : expanded ? '收起' : '展开',
        ),
      ),
      expanded
        ? el(
            'div',
            { className: 'pb-fold-body' },
            state.needDate
              ? el(
                  'div',
                  { className: 'pb-row' },
                  el('span', { className: 'pb-kv' }, '单日视图统计日期：'),
                  el('input', {
                    className: 'pb-input',
                    type: 'date',
                    value: state.fallbackDate || '',
                    onChange: (e) => collector.setFallbackDate(e.target.value),
                  }),
                  el('button', { type: 'button', className: 'sb-btn', onClick: () => void collector.collectCurrentPage() }, '用该日期重新读取'),
                )
              : null,
            el(
              'div',
              { className: 'sb-check-group' },
              el(
                'label',
                { className: 'sb-check', title: '默认增量：已结算日期上已存在的行自动跳过；覆盖：本次读取的行全部覆盖写入' },
                el('input', {
                  type: 'checkbox',
                  checked: state.mode === 'overwrite',
                  onChange: (e) => {
                    collector.setMode(e.target.checked ? 'overwrite' : 'incremental');
                    if (ui.importFile) void runFileImport({ dryRun: true });
                    else void collector.preview();
                  },
                }),
                '覆盖已结算历史数据',
              ),
              el(
                'label',
                { className: 'sb-check', title: '实验功能：旁听页面自身已发起的报表接口响应（不额外请求），适合虚拟滚动表格' },
                el('input', {
                  type: 'checkbox',
                  checked: Boolean(state.captureEnabled),
                  onChange: (e) => void enableCapture(e.target.checked),
                }),
                '接口被动捕获（实验）',
              ),
            ),
          )
        : null,
    );
  }

  function renderDrawer(state, datasets, action) {
    const hasExtractCard = Boolean(state.buffer.length || state.preview || state.result || state.lastExtract);
    // 抽屉打开时 shadow_bar 会隐藏底部 ticker，因此必须在抽屉顶部直接展示错误/阻断提示
    const errorBanner =
      state.status !== PROMO_STATES.BLOCKED && state.error
        ? el(
            'div',
            { className: state.status === PROMO_STATES.ERROR ? 'sb-banner-danger' : 'sb-banner-warn' },
            state.error,
          )
        : null;
    bar.setDrawerContent(
      el(
        'div',
        { className: 'pb-stack' },
        state.status === PROMO_STATES.BLOCKED
          ? el('div', { className: 'sb-banner-danger' }, `已熔断：${state.error}。请人工完成验证 / 重新登录后，点击顶条「已完成验证，解除熔断」。`)
          : null,
        errorBanner,
        renderShopBar(state),
        renderSplitShopWarningCard(state),
        ui.shopEditing || !hasShopIdentity(state.shop) ? renderShopEditor(state) : null,
        hasExtractCard ? renderBufferAndExtractCard(state) : null,
        renderTargetHintCard(state),
        renderNeedCard(state, action),
        renderFlowCard(state, action),
        renderFileImportSection(state, action),
        renderInventoryCard(state, datasets),
        renderOptionsFold(state),
      ),
    );
  }

  function render(state) {
    const datasets = getPlanDatasets(state);
    const today = state.plan?.today || state.plan?.scope?.today || '';
    const action = summarizeActionPlan({
      datasets,
      activeSpecId: state.specId,
      today,
      importRecommended: Boolean(platformMeta.importRecommended),
    });
    const scopeTag =
      platformMeta.importRecommended && datasets.length > 1
        ? {
            text: action.copyDateText
              ? `建议 ${action.copyDateText.replace(/^\d{4}-/, '').replace(/ ~ \d{4}-/, '~')}${action.badgeText ? ` · ${action.badgeText}` : ''}`
              : action.badgeText,
            tone: action.tone,
          }
        : describeScope(state.plan?.scope);
    const busy = [PROMO_STATES.EXTRACTING, PROMO_STATES.PREVIEWING, PROMO_STATES.SUBMITTING].includes(state.status) || ui.importLoading;
    const blocked = state.status === PROMO_STATES.BLOCKED;
    const isAllFresh = Boolean(state.plan?.scope) && !action.needsCollect;
    const readyBadge = ui.importPreview
      ? [`报表待入库 ${ui.importPreview.totals?.accepted ?? 0} 行`, 'primary']
      : state.buffer.length && !hasShopIdentity(state.shop)
        ? ['待确认店铺', 'warn']
        : state.buffer.length
          ? [`已缓冲 ${state.buffer.length} 行`, 'primary']
          : !state.plan?.scope
            ? ['检查中', 'neutral']
            : isAllFresh
              ? ['✓ 无需采集', 'success']
              : action.verdictState === 'refresh'
                ? ['↻ 需要刷新', 'primary']
                : ['● 需要采集', 'warn'];

    const badge = {
      [PROMO_STATES.IDLE]: ['初始化', 'neutral'],
      [PROMO_STATES.READY]: readyBadge,
      [PROMO_STATES.EXTRACTING]: ['读取中', 'primary'],
      [PROMO_STATES.PREVIEWING]: ['试算中', 'primary'],
      [PROMO_STATES.SUBMITTING]: ['入库中', 'primary'],
      [PROMO_STATES.DONE]: [isAllFresh ? '✓ 无需采集' : '已入库', 'success'],
      [PROMO_STATES.BLOCKED]: ['风控熔断', 'danger'],
      [PROMO_STATES.ERROR]: ['失败', 'danger'],
    }[state.status] || ['', 'neutral'];
    bar.setBadge(badge[0], badge[1]);

    const bufferSummary = state.buffer.length
      ? `缓冲 ${state.buffer.length} 行 · ${state.captureCount} 次 · ${shortDate(state.bufferDates.first)}~${shortDate(state.bufferDates.last)}`
      : '';
    bar.setMidContent(
      renderSpecSelect(state),
      renderShopChip(state),
      el('span', { className: `sb-badge tone-${scopeTag.tone}`, title: action.headline || state.plan?.scope?.summary || '' }, scopeTag.text),
      bufferSummary
        ? el(
            'span',
            { className: 'sb-muted sb-text-ellipsis', title: bufferSummary },
            bufferSummary,
          )
        : null,
    );

    const pv = state.preview;
    const impPv = ui.importPreview;
    const hasPendingConfirm = Boolean(impPv || (state.buffer.length && pv));
    const barFileInput = el('input', {
      type: 'file',
      accept: '.xlsx,.csv',
      style: { display: 'none' },
      onChange: (e) => {
        const f = e.target?.files?.[0];
        if (f) void handlePickReportFile(f);
        if (e.target) e.target.value = '';
      },
    });
    const importBtn = el(
      'button',
      {
        type: 'button',
        className: platformMeta.importRecommended && !hasPendingConfirm ? 'sb-btn sb-btn-primary' : 'sb-btn',
        disabled: busy || blocked,
        title: '导入从「报表下载」导出的 .xlsx / .csv 文件（1 个文件同时入库汇总+商品分日）',
        onClick: () => barFileInput.click(),
      },
      ui.importLoading ? '解析中…' : '导入报表(.xlsx)',
    );
    const collectBtn = el(
      'button',
      {
        type: 'button',
        className: platformMeta.importRecommended
          ? 'sb-btn sb-btn-ghost'
          : hasPendingConfirm
            ? 'sb-btn'
            : 'sb-btn sb-btn-primary',
        disabled: busy || blocked,
        title: '只读读取当前页已显示的报表数据，累积到缓冲区（可翻页后多次点击）',
        onClick: async () => {
          ui.importResult = null;
          await collector.collectCurrentPage();
          const st = collector.getState();
          if (!hasShopIdentity(st.shop)) ui.shopEditing = true;
          // 采集后始终展开明细并定位到顶部，确保试算预览或阻断原因（如未确认店铺）即时可见
          bar.toggleDrawer(true, { userInitiated: true });
          render(st);
          if (bar.drawerBodyEl) bar.drawerBodyEl.scrollTop = 0;
        },
      },
      state.status === PROMO_STATES.EXTRACTING ? '读取中…' : '采集当前页',
    );
    const confirmCount = impPv ? impPv.totals?.accepted ?? 0 : pv ? pv.accepted : 0;
    const impHasCov = Boolean(impPv && ui.coverageStart && ui.coverageEnd);
    const confirmDisabled = busy || blocked || (!impPv && (!state.buffer.length || !pv)) || (!impHasCov && confirmCount === 0);
    const confirmTitle =
      !impPv && state.buffer.length && !hasShopIdentity(state.shop)
        ? '请先在引导面板确认当前店铺，保存后自动试算并启用入库'
        : !impPv && !state.buffer.length
          ? '请先点击「采集当前页」或导入报表'
          : '确认后才写入资料库（按店铺 / 报表分别存放）';
    const drawerOpen = bar.isDrawerOpen();

    bar.setActions(
      barFileInput,
      platformMeta.importRecommended ? importBtn : collectBtn,
      platformMeta.importRecommended ? collectBtn : importBtn,
      el(
        'button',
        {
          type: 'button',
          className: confirmDisabled ? 'sb-btn' : 'sb-btn sb-btn-success',
          disabled: confirmDisabled,
          title: confirmTitle,
          onClick: () => {
            if (impPv) void runFileImport({ dryRun: false });
            else void collector.submit();
          },
        },
        confirmCount ? `确认入库 ${confirmCount}` : '确认入库',
      ),
      state.buffer.length || impPv
        ? el(
            'button',
            {
              type: 'button',
              className: 'sb-btn sb-btn-ghost',
              disabled: busy,
              onClick: () => {
                ui.importFile = null;
                ui.importPreview = null;
                ui.importError = '';
                ui.coverageStart = '';
                ui.coverageEnd = '';
                collector.clearBuffer();
              },
            },
            '清空',
          )
        : null,
      blocked
        ? el('button', { type: 'button', className: 'sb-btn sb-btn-danger', onClick: () => collector.resetBlocked() }, '已完成验证，解除熔断')
        : el(
            'button',
            {
              type: 'button',
              className: `sb-btn ${drawerOpen ? 'is-active' : 'sb-btn-ghost'}`,
              'aria-expanded': drawerOpen ? 'true' : 'false',
              onClick: () => bar.toggleDrawer(undefined, { userInitiated: true }),
            },
            '引导/明细',
          ),
    );

    if (blocked || state.status === PROMO_STATES.ERROR || ui.importError) {
      bar.setLiveTicker(ui.importError || state.error || '失败', 'danger');
    } else if (state.error) {
      bar.setLiveTicker(state.error, 'warn');
    } else if (impPv) {
      const t = impPv.totals || {};
      bar.setLiveTicker(`文件试算：新增 ${t.would_insert} · 更新 ${t.would_update} · 跳过已结算 ${t.skipped_settled}，确认后入库`, 'primary');
    } else if (pv) {
      bar.setLiveTicker(`试算：新增 ${pv.would_insert} · 更新 ${pv.would_update} · 跳过已结算 ${pv.skipped_settled}，确认后入库`, 'primary');
    } else if (state.status === PROMO_STATES.DONE && state.result) {
      bar.setLiveTicker(`入库完成：新增 ${state.result.inserted} · 更新 ${state.result.updated} · 跳过 ${state.result.skipped_settled}`, 'success');
    } else if (ui.importResult) {
      const t = ui.importResult.totals || {};
      bar.setLiveTicker(`报表入库完成：新增 ${t.inserted} · 更新 ${t.updated} · 跳过已结算 ${t.skipped_settled}`, 'success');
    } else if (state.plan?.scope) {
      bar.setLiveTicker(action.headline || state.plan.scope.summary, scopeTag.tone);
    }
    renderDrawer(state, datasets, action);
  }

  // ---- 初始化 ----
  if (stored[CAPTURE_KEY]) void enableCapture(true);
  render(collector.getState());
  const firstPlan = await collector.refreshPlan();
  if (ui.targetHint) {
    applyTargetHintShop(ui.targetHint, firstPlan?.shops || []);
  }
  // 仅当用户主动从工作台点「去采集」带 targetHint 跳转时自动展开抽屉，默认保持轻量顶条不遮挡宿主页
  if (ui.targetHint) bar.toggleDrawer(true, { force: true });

  // SPA 页头异步渲染：首屏未识别店铺时稍后再只读识别一次（用户手动确认的店铺不覆盖）
  for (const delay of [2000, 6000]) {
    setTimeout(() => {
      if (!isRuntimeContextValid()) return;
      const st = collector.getState();
      if (st.shop.source !== 'none' || st.status === PROMO_STATES.BLOCKED) return;
      const detected = detectShopFromDom(document, platformMeta);
      if (hasShopIdentity(detected)) {
        ui.shopEditing = false;
        ui.shopError = '';
        ui.shopDraftName = detected.shop_name;
        ui.shopDraftId = detected.shop_id;
        void collector.setShop(detected);
      }
    }, delay);
  }

  // SPA 路由变化：缓冲为空时按新路由重新识别报表并刷新范围
  let lastHref = window.location.href;
  const routeTimer = setInterval(() => {
    if (!isRuntimeContextValid()) {
      clearInterval(routeTimer);
      sentinel.stop();
      return;
    }
    if (window.location.href === lastHref) return;
    lastHref = window.location.href;
    const st = collector.getState();
    if (st.buffer.length || st.manualSpec) return;
    const { resolvePromoSpec } = specsMod;
    const resolved = resolvePromoSpec(lastHref, {});
    if (resolved.spec && resolved.spec.id !== st.specId) void collector.setSpec(resolved.spec.id, { manual: false });
  }, 1500);

  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener((message) => {
        if (message?.type === MSG.RISK_STATE_CHANGED) {
          const brk = message.breaks?.[PROMO_RISK_SHOP_KEY(platform)];
          if (brk?.broken) collector.block(brk.reason);
          else if (collector.getState().status === PROMO_STATES.BLOCKED) {
            sentinel.reset();
            collector.resetBlocked();
          }
        } else if (message?.type === MSG.BRIDGE_SETTINGS_CHANGED) {
          void collector.refreshPlan();
        } else if (message?.type === MSG.DATASOURCE_DATA_UPDATED) {
          if (message.kind === 'merge' && (!message.platform || message.platform === platform)) {
            const srcShop = message.sourceShop || null;
            const tgtShop = message.targetShop || null;
            if (ui.targetHint && srcShop && matchesShopIdentity(ui.targetHint, srcShop, { currentShopKey: ui.targetHint.shop_key })) {
              ui.targetHint = null;
            }
            const curShop = collector.getState().shop;
            // 仅当本标签页当前处于已合并的 sourceShop 时切换到 targetShop，避免误切同平台其他店铺
            if (
              srcShop &&
              tgtShop &&
              (tgtShop.shop_name || tgtShop.shop_id) &&
              matchesShopIdentity(curShop, srcShop)
            ) {
              ui.shopDraftName = tgtShop.shop_name || '';
              ui.shopDraftId = tgtShop.shop_id || '';
              ui.shopEditing = false;
              clearImportUi();
              void collector.setShop({ shop_name: tgtShop.shop_name || '', shop_id: tgtShop.shop_id || '', source: 'manual' });
            } else {
              void collector.refreshPlan();
            }
          } else if (
            (!message.platform || message.platform === platform) &&
            (!message.kind || message.kind === 'promo')
          ) {
            void collector.refreshPlan();
          }
        } else if (message?.type === MSG.DATASOURCE_TARGET_HINT_UPDATED) {
          const next = parseTargetHint(message.hint, `${platform}.promo`);
          if (next) {
            ui.targetHint = next;
            const switched = applyTargetHintShop(next, collector.getState().plan?.shops || []);
            if (document.visibilityState === 'visible') {
              bar.toggleDrawer(true, { userInitiated: true });
            }
            if (!switched) render(collector.getState());
          }
        }
      });
    }
  } catch {
    // ignore invalidated context
  }
})();
