/**
 * 阶段二：三平台商品发布页顶部填充条（Shadow DOM）
 *
 * 适配顺序：拼多多（PDD）→ 淘宝千牛（TB）→ 京东（JD）
 * 最高优先级安全护栏：
 * 1. 进入发布页立即执行只读 detectContext()，若为在售（onsale）或审核中（under_review），顶条自动切红色只读锁并禁用全部写入按钮；
 * 2. 严禁使用 innerHTML，仅使用 dom_primitives.js 的 el() / clearNode()；
 * 3. 基础/SKU 本地快填与图片/视频空间选图按模块执行（已移除主动限流等待，仅保留同店铺串行与被动风控熔断）；
 * 4. 严禁自动点击保存草稿、放入仓库、提交或发布上架按钮，仅支持用户人工保存后被动记录草稿回执。
 */

(() => {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL || typeof document === 'undefined') {
    return;
  }

  const HOST_ID = 'sp-publish-fill-bar';
  if (document.getElementById(HOST_ID)) return;

  // 优先读取 active_shop_binding（多店铺严格隔离），仅在旧版响应无 shop_bindings 字段时回退 draft/pack 目录
  function extractEffectivePackFolder(
    packResp,
    normalizeFolderPath,
    isMatchableFolder,
    extractActiveShopBinding,
    activeShopId = '',
  ) {
    if (typeof extractActiveShopBinding === 'function') {
      const bindingInfo = extractActiveShopBinding(packResp, activeShopId);
      if (bindingInfo.hasBindingContract) {
        const normalized = normalizeFolderPath(bindingInfo.folderName);
        return normalized && isMatchableFolder(normalized) ? normalized : '';
      }
    }
    const raw = packResp?.data && typeof packResp.data === 'object' ? packResp.data : (packResp ?? {});
    const draftRaw = raw?.draft?.draft?.folder_name ?? raw?.draft?.folder_name ?? '';
    const packObj = raw?.pack && typeof raw.pack === 'object' ? raw.pack : raw;
    const payloadObj =
      packObj?.pack && typeof packObj.pack === 'object'
        ? packObj.pack
        : (packObj?.payload && typeof packObj.payload === 'object' ? packObj.payload : packObj);
    const packRaw =
      packObj?.folderName ??
      packObj?.folder_name ??
      packObj?.material_folder ??
      payloadObj?.folderName ??
      payloadObj?.folder_name ??
      payloadObj?.material_folder ??
      '';
    for (const candidate of [draftRaw, packRaw]) {
      const normalized = normalizeFolderPath(candidate);
      if (normalized && isMatchableFolder(normalized)) return normalized;
    }
    return '';
  }

  // 优先读取 active_shop_binding 中的独立视频目录（多店铺严格隔离），无 shop_bindings 契约时回退旧 draft/pack
  function extractEffectiveVideoFolder(
    packResp,
    normalizeTbVideoFolder,
    isMatchableFolder,
    extractActiveShopBinding,
    activeShopId = '',
  ) {
    if (typeof extractActiveShopBinding === 'function') {
      const bindingInfo = extractActiveShopBinding(packResp, activeShopId);
      if (bindingInfo.hasBindingContract) {
        const normalized = normalizeTbVideoFolder(bindingInfo.videoFolderName);
        return normalized && isMatchableFolder(normalized) ? normalized : '';
      }
    }
    const raw = packResp?.data && typeof packResp.data === 'object' ? packResp.data : (packResp ?? {});
    const draftInner = raw?.draft?.draft && typeof raw.draft.draft === 'object' ? raw.draft.draft : null;
    const draftOuter = raw?.draft && typeof raw.draft === 'object' ? raw.draft : null;
    if (draftInner && Object.prototype.hasOwnProperty.call(draftInner, 'video_folder_name')) {
      const norm = normalizeTbVideoFolder(draftInner.video_folder_name);
      return norm && isMatchableFolder(norm) ? norm : '';
    }
    if (draftOuter && Object.prototype.hasOwnProperty.call(draftOuter, 'video_folder_name')) {
      const norm = normalizeTbVideoFolder(draftOuter.video_folder_name);
      return norm && isMatchableFolder(norm) ? norm : '';
    }
    const packObj = raw?.pack && typeof raw.pack === 'object' ? raw.pack : raw;
    const payloadObj =
      packObj?.pack && typeof packObj.pack === 'object'
        ? packObj.pack
        : (packObj?.payload && typeof packObj.payload === 'object' ? packObj.payload : packObj);
    const packRaw =
      packObj?.videoFolderName ??
      packObj?.video_folder_name ??
      payloadObj?.videoFolderName ??
      payloadObj?.video_folder_name ??
      '';
    const normalized = normalizeTbVideoFolder(packRaw);
    return normalized && isMatchableFolder(normalized) ? normalized : '';
  }

  function detectPlatformFromUrl(href) {
    const s = String(href || '');
    if (/mms\.pinduoduo\.com/i.test(s)) return 'pdd';
    if (/item\.upload\.taobao\.com|taobao\.com/i.test(s)) return 'tb';
    if (/wares-jdm\.jd\.com/i.test(s)) return 'jd';
    return '';
  }

  function sendSwMessage(payload) {
    return new Promise((resolve) => {
      try {
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage || ('id' in chrome.runtime && !chrome.runtime.id)) {
          resolve({ ok: false, error: '扩展上下文已更新，请刷新当前页面' });
          return;
        }
        chrome.runtime.sendMessage(payload, (resp) => {
          const lastErr = typeof chrome !== 'undefined' ? chrome.runtime?.lastError : null;
          if (lastErr) {
            resolve({ ok: false, error: lastErr.message });
            return;
          }
          resolve(resp || { ok: false, error: 'empty_response' });
        });
      } catch (err) {
        resolve({ ok: false, error: String(err?.message || err) });
      }
    });
  }

  async function initPublishBar() {
    const platform = detectPlatformFromUrl(location.href);
    if (!platform) return;

    const [{ FEATURE_KEYS }, { ensureContentFeatureOrWait }] = await Promise.all([
      import(chrome.runtime.getURL('shared/protocol.js')),
      import(chrome.runtime.getURL('shared/feature_gate.js')),
    ]);
    await ensureContentFeatureOrWait({
      featureKey: FEATURE_KEYS.PLATFORM_PUBLISH,
      hostId: HOST_ID,
    });

    const [
      { createShadowBar },
      { el },
      { MSG, PLATFORM_URLS },
      { RiskGate, RiskBreakerError },
      { startRiskSentinel },
      {
        LISTING_STATE,
        isVideoAssetItem,
        normalizePack,
        normalizeFolderPath,
        normalizeTbVideoFolder,
        indexMappingsBySha,
        parseUrlParams,
      },
      {
        hasCompiledPackResponse,
        isMatchableFolder,
        resolvePublishReadiness,
        getPublishActionStates,
        getTopBadgeSpec,
        renderReadinessPill,
      },
      {
        PUBLISH_SHOP_SWITCHER_CSS,
        buildShopScopedUrl,
        createShopSwitcherController,
        extractActiveShopBinding,
        extractUrlShopHint,
        isConfirmedPublishShop,
        normalizePromoCandidates,
        normalizePublishShop,
        normalizePublishShopList,
        readLastConfirmedShop,
        resolveActivePublishShop,
        writeLastConfirmedShop,
      },
      adapterMod,
    ] = await Promise.all([
      import(chrome.runtime.getURL('content/shadow_bar.js')),
      import(chrome.runtime.getURL('shared/dom_primitives.js')),
      import(chrome.runtime.getURL('shared/protocol.js')),
      import(chrome.runtime.getURL('shared/risk_gate.js')),
      import(chrome.runtime.getURL('content/risk_sentinel.js')),
      import(chrome.runtime.getURL('content/publish/adapters/base_adapter.js')),
      import(chrome.runtime.getURL('content/publish/publish_readiness.js')),
      import(chrome.runtime.getURL('shared/publish_shop.js')),
      import(chrome.runtime.getURL(`content/publish/adapters/${platform}_adapter.js`)),
    ]);

    const adapter =
      platform === 'pdd'
        ? adapterMod.createPddAdapter()
        : platform === 'tb'
          ? adapterMod.createTbAdapter()
          : adapterMod.createJdAdapter();

    // 最高优先级：进入页面立即只读判定商品状态
    let ctx = adapter.detectContext(document, location.href);
    const platformInfo = PLATFORM_URLS[platform] || {
      label: platform.toUpperCase(),
      materialSpace: '',
      endpointNote: '保存草稿（严禁自动上架）',
    };

    const LISTING_STATE_LABELS = {
      [LISTING_STATE.NEW]: '新建态',
      [LISTING_STATE.DRAFT]: '草稿态',
      [LISTING_STATE.ONSALE]: '在售只读锁',
      [LISTING_STATE.UNDER_REVIEW]: '审核中只读锁',
      [LISTING_STATE.UNKNOWN]: '状态待确认',
    };

    function getListingStateLabel(listingState = ctx.listingState) {
      return LISTING_STATE_LABELS[listingState] || '发布页';
    }

    const urlParams = parseUrlParams(location.href);
    const preferredCoreId = urlParams.get('coreId') || urlParams.get('core_id') || '';

    const state = {
      context: ctx,
      readOnlyLocked: Boolean(ctx.readOnlyLocked),
      lockReason: ctx.lockReason || '',
      products: [],
      selectedCoreId: preferredCoreId,
      publishShops: [],
      promoCandidates: [],
      activeShop: null,
      shopSource: 'none',
      detectedShopName: ctx.shopDetected ? String(ctx.shopName || '') : '',
      urlShopHint: extractUrlShopHint(location.href),
      manualShopSelected: false,
      shopSyncInFlight: false,
      pack: null,
      packStatus: preferredCoreId ? 'loading' : 'unselected',
      packError: '',
      mappingsError: '',
      loadSeq: 0,
      mappings: [],
      mappingsBySha: new Map(),
      running: false,
      paused: false,
      stopRequested: false,
      waitingSkipResolve: null,
      waitingSkipLabel: '',
      riskBroken: false,
      riskReason: '',
      recordingReceipt: false,
      resettingRisk: false,
      activeTab: 'log', // 'log' | 'diff'
      logFilter: 'all', // 'all' | 'alerts'
      logs: [],
      diffReport: null,
      lastReceipt: null,
    };

    const getActiveShopId = () => (isConfirmedPublishShop(state.activeShop) ? state.activeShop.shop_id : '');
    const getActiveShopName = () => (isConfirmedPublishShop(state.activeShop) ? state.activeShop.shop_name : '');
    const hasConfirmedShop = () => Boolean(getActiveShopId());
    const getRiskShopKey = () => `${platform}:${getActiveShopId() || 'default'}`;

    let bar = null;
    let shopSwitcher = null;
    let meterTimer = null;

    const updateBarTitle = () => {
      const shopName = getActiveShopName();
      bar?.setTitle?.(shopName ? `${platformInfo.label} · ${shopName}` : platformInfo.label);
    };

    function refreshPageContext({ rerender = false } = {}) {
      let changed = false;
      let shouldResyncShop = false;
      try {
        const latest = adapter.detectContext(document, location.href);
        if (!latest) return ctx;

        const prevDetectedName = state.detectedShopName;
        const prevPlatId = String(ctx.platformShopId || '').trim();
        const nextDetectedName = latest.shopDetected ? String(latest.shopName || '').trim() : '';
        const nextPlatId = latest.shopDetected ? String(latest.platformShopId || '').trim() : '';
        if (latest.shopDetected && (nextDetectedName !== prevDetectedName || nextPlatId !== prevPlatId || !hasConfirmedShop())) {
          shouldResyncShop = true;
        }
        ctx.shopId = latest.shopId;
        ctx.shopName = latest.shopName;
        ctx.platformShopId = latest.platformShopId;
        ctx.shopDetected = latest.shopDetected;
        ctx.isPlaceholderShop = latest.isPlaceholderShop;
        state.detectedShopName = nextDetectedName;

        if (latest.goodsId !== ctx.goodsId) {
          ctx.goodsId = latest.goodsId;
        }
        if (latest.draftId !== ctx.draftId) {
          ctx.draftId = latest.draftId;
        }
        if (latest.listingState && latest.listingState !== ctx.listingState) {
          ctx.listingState = latest.listingState;
          changed = true;
        }
        const nextLocked = Boolean(latest.readOnlyLocked);
        if (nextLocked !== state.readOnlyLocked) {
          state.readOnlyLocked = nextLocked;
          ctx.readOnlyLocked = nextLocked;
          changed = true;
        }
        if (nextLocked && latest.lockReason && latest.lockReason !== state.lockReason) {
          state.lockReason = latest.lockReason;
          ctx.lockReason = latest.lockReason;
          changed = true;
        } else if (!nextLocked && state.lockReason) {
          state.lockReason = '';
          ctx.lockReason = '';
          changed = true;
        }
      } catch {
        // 忽略 SPA 瞬时 DOM 探测异常
      }
      if (shouldResyncShop && !state.running) {
        void syncPublishShop({ reason: 'dom_change' });
      }
      if (changed && rerender && bar) {
        renderBar();
      }
      return ctx;
    }

    const pushLog = ({ tier, step, message, elapsedMs = 0, tone = 'neutral', needsHuman = false }) => {
      const ts = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      state.logs.unshift({ ts, tier, step, message, elapsedMs, tone, needsHuman });
      if (state.logs.length > 100) state.logs.length = 100;
      const tickerTone = needsHuman ? 'warn' : tone;
      bar?.setLiveTicker(`${step || tier} · ${message}`, tickerTone);
      if ((tickerTone === 'warn' || tickerTone === 'danger') && bar && !bar.isDrawerOpen()) {
        bar.incrementAlertCount();
        renderBar();
        return;
      }
      renderDrawer();
    };

    const gate = new RiskGate({
      defaultShopKey: getRiskShopKey(),
      onStateChange: () => {
        renderBar();
      },
    });

    const sentinel = startRiskSentinel({
      doc: document,
      win: window,
      onRiskHit: async (hit) => {
        const riskKey = getRiskShopKey();
        state.stopRequested = true;
        state.running = false;
        state.paused = false;
        if (state.waitingSkipResolve) {
          state.waitingSkipResolve('stop');
          state.waitingSkipResolve = null;
        }
        state.riskBroken = true;
        state.riskReason = hit.reason || '检测到风控验证/异常响应，已立即熔断';
        gate.tripBreaker(riskKey, state.riskReason);
        pushLog({ tier: '风控熔断', step: '哨兵告警', message: state.riskReason, tone: 'danger' });
        await sendSwMessage({
          type: MSG.RISK_TRIGGER_BREAK,
          shopKey: riskKey,
          platform,
          reason: state.riskReason,
          code: hit.code || 'RISK_HIT',
        });
        renderBar();
        bar?.setDrawerSize('compact');
        bar?.toggleDrawer(true, { force: true });
      },
    });

    bar = createShadowBar({
      id: HOST_ID,
      title: platformInfo.label,
      badgeText: state.readOnlyLocked ? state.lockReason : getListingStateLabel(ctx.listingState),
      badgeTone: state.readOnlyLocked ? 'danger' : 'neutral',
      drawerTitle: `${platformInfo.label} 填充日志与核对`,
      onOpenSidePanel: () => sendSwMessage({ type: MSG.OPEN_SIDE_PANEL }),
      onDrawerChange: () => renderBar(),
    });

    bar.shadow.append(
      el(
        'style',
        null,
        `
        .sp-pub-row { display: inline-flex; align-items: center; gap: 5px; flex-wrap: wrap; font-size: 12px; }
        .sp-pub-bar-row { display: inline-flex; align-items: center; gap: 6px; flex-wrap: nowrap; flex-shrink: 0; font-size: 12px; }
        .sp-pub-select { height: 28px; width: 168px; min-width: 120px; max-width: 185px; border: 1px solid var(--sp-border); border-radius: 6px; background: #fff; color: var(--sp-fg); padding: 0 7px; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex-shrink: 0; }
        .sp-pub-btn { height: 28px; border-radius: 6px; border: 1px solid var(--sp-border); background: #fff; color: var(--sp-fg); padding: 0 7px; font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; display: inline-flex; align-items: center; gap: 3px; }
        .sp-pub-btn:hover:not(:disabled) { background: var(--sp-surface); }
        .sp-pub-btn:disabled { opacity: 0.4; cursor: not-allowed; }
        .sp-pub-btn.primary { background: var(--sp-primary); border-color: var(--sp-primary); color: #fff; }
        .sp-pub-btn.primary:hover:not(:disabled) { background: var(--sp-primary-hover); }
        .sp-pub-btn.warn { background: var(--sp-warn-bg); border-color: var(--sp-warn-border); color: #b45309; }
        .sp-pub-btn.danger { background: var(--sp-danger); border-color: var(--sp-danger); color: #fff; }
        .sp-pub-btn.tab-active,
        .sp-pub-btn.tab-active:hover:not(:disabled) { background: var(--sp-fg); color: #fff; border-color: var(--sp-fg); }
        .sp-pub-pill { display: inline-flex; align-items: center; gap: 4px; min-height: 24px; padding: 2px 7px; border-radius: 999px; font-size: 12px; font-family: var(--sp-mono); border: 1px solid var(--sp-border-soft); background: var(--sp-surface); color: var(--sp-fg-secondary); white-space: nowrap; }
        .sp-pub-pill.ok { background: var(--sp-success-bg); border-color: var(--sp-success-border); color: #15803d; }
        .sp-pub-pill.warn { background: var(--sp-warn-bg); border-color: var(--sp-warn-border); color: #b45309; cursor: pointer; }
        .sp-pub-pill.danger { background: var(--sp-danger-bg); border-color: var(--sp-danger-border); color: var(--sp-danger); font-weight: 600; }
        button.sp-pub-pill.danger { cursor: pointer; }
        .sp-pub-lock-banner { display: inline-flex; align-items: center; gap: 8px; max-width: 400px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 3px 9px; border-radius: 8px; background: var(--sp-danger-bg); border: 1px solid var(--sp-danger-border); color: var(--sp-danger); font-weight: 600; font-size: 12px; }
        .sp-pub-drawer { display: flex; flex-direction: column; gap: 6px; font-size: 12px; color: var(--sp-fg); }
        .sp-pub-tabs { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
        .sp-pub-filter-btn { min-height: 24px; height: 24px; border-radius: 999px; border: 1px solid var(--sp-border-soft); background: var(--sp-surface); color: var(--sp-fg-secondary); padding: 0 8px; font-size: 12px; cursor: pointer; }
        .sp-pub-filter-btn.active { background: var(--sp-fg); border-color: var(--sp-fg); color: #fff; }
        .sp-pub-log-list { max-height: 225px; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
        .sp-pub-log-item { display: flex; flex-direction: column; gap: 2px; padding: 5px 8px; border-radius: 6px; background: var(--sp-surface-warm); border: 1px solid var(--sp-border-soft); line-height: 1.4; }
        .sp-pub-log-head { display: flex; align-items: center; gap: 6px; width: 100%; font-size: 12px; }
        .sp-pub-log-time { font-family: var(--sp-mono); opacity: 0.68; flex-shrink: 0; }
        .sp-pub-log-step { font-weight: 600; flex-shrink: 0; }
        .sp-pub-log-elapsed { margin-left: auto; font-family: var(--sp-mono); opacity: 0.65; flex-shrink: 0; }
        .sp-pub-log-msg { width: 100%; font-size: 12px; word-break: break-word; overflow-wrap: anywhere; }
        .sp-pub-log-item.ok { background: var(--sp-success-bg); border-color: var(--sp-success-border); color: #15803d; }
        .sp-pub-log-item.warn { background: var(--sp-warn-bg); border-color: var(--sp-warn-border); color: #b45309; }
        .sp-pub-log-item.danger { background: var(--sp-danger-bg); border-color: var(--sp-danger-border); color: var(--sp-danger); }
        .sp-pub-diff-wrap { max-height: 46vh; overflow-y: auto; border: 1px solid var(--sp-border-soft); border-radius: 8px; }
        .sp-pub-diff-table { width: 100%; border-collapse: collapse; font-size: 12px; }
        .sp-pub-diff-table th, .sp-pub-diff-table td { text-align: left; padding: 4px 6px; border-bottom: 1px solid var(--sp-border-soft); }
        .sp-pub-diff-table th { background: var(--sp-surface); color: var(--sp-fg-secondary); font-weight: 600; position: sticky; top: 0; }
        .sp-pub-diff-match { color: #15803d; font-weight: 600; }
        .sp-pub-diff-mismatch { color: var(--sp-danger); font-weight: 600; }
        .sp-pub-diff-missing { color: #b45309; font-weight: 600; }
        .sp-pub-footer { padding: 5px 8px; border-radius: 6px; background: var(--sp-warn-bg); border: 1px solid var(--sp-warn-border); color: #92400e; font-size: 12px; font-weight: 500; display: flex; justify-content: space-between; align-items: center; gap: 6px; }
        ${PUBLISH_SHOP_SWITCHER_CSS}
        `,
      ),
    );

    async function loadRegisteredPublishShops() {
      const resp = await sendSwMessage({ type: MSG.PUBLISH_SHOPS_LIST, platform });
      const raw = resp?.data ?? resp ?? {};
      const shops = normalizePublishShopList(raw.shops ?? raw.items ?? [], platform);
      const promoCandidates = normalizePromoCandidates(raw.promo_candidates ?? [], shops, platform);
      state.publishShops = shops;
      state.promoCandidates = promoCandidates;
      return { shops, promoCandidates };
    }

    async function registerPublishShopViaSw({ shop_name, platform_shop_id }) {
      const resp = await sendSwMessage({
        type: MSG.PUBLISH_SHOP_CREATE,
        platform,
        shop_name,
        ...(platform_shop_id ? { platform_shop_id } : {}),
      });
      if (resp?.ok === false) {
        throw new Error(resp.error || '创建发布店铺失败');
      }
      return resp?.data ?? resp;
    }

    async function applyActiveShopSwitch(nextShop, { source = 'manual', warning = '', reloadPack = true } = {}) {
      const prevId = getActiveShopId();
      const nextId = isConfirmedPublishShop(nextShop) ? nextShop.shop_id : '';
      state.activeShop = nextId ? nextShop : null;
      state.shopSource = nextId ? source : 'none';
      if (source === 'manual') {
        state.manualShopSelected = true;
      }
      if (nextId) {
        await writeLastConfirmedShop(platform, nextShop);
      }
      updateBarTitle();

      const shopChanged = prevId !== nextId;
      if (shopChanged) {
        state.mappings = [];
        state.mappingsBySha = new Map();
        state.mappingsError = '';
        state.diffReport = null;
      }
      if (warning) {
        pushLog({ tier: '防跨店提醒', step: '店铺校验', message: warning, tone: 'warn' });
      } else if (shopChanged && nextId && source === 'manual') {
        pushLog({
          tier: '店铺切换',
          step: '切换店铺',
          message: `已切换至「${nextShop.shop_name}」，已按该店重新加载目录绑定与素材映射`,
          tone: 'ok',
        });
      }
      if (shopChanged && reloadPack && state.selectedCoreId) {
        await loadSelectedPack(state.selectedCoreId);
      } else {
        renderBar();
      }
      shopSwitcher?.refreshPopover?.();
    }

    async function syncPublishShop({ reason = 'init', reloadShops = false } = {}) {
      if (state.shopSyncInFlight) return state.activeShop;
      state.shopSyncInFlight = true;
      try {
        try {
          const latest = adapter.detectContext(document, location.href);
          if (latest) {
            ctx.shopId = latest.shopId;
            ctx.shopName = latest.shopName;
            ctx.platformShopId = latest.platformShopId;
            ctx.shopDetected = latest.shopDetected;
            ctx.isPlaceholderShop = latest.isPlaceholderShop;
            state.detectedShopName = latest.shopDetected ? String(latest.shopName || '') : '';
          }
        } catch {
          // 忽略 SPA 瞬时 DOM 探测异常
        }
        if (reloadShops || state.publishShops.length === 0) {
          await loadRegisteredPublishShops();
        }
        if (reason !== 'init' && !ctx?.shopDetected && hasConfirmedShop()) {
          return state.activeShop;
        }
        const lastConfirmed = await readLastConfirmedShop(platform);
        const res = await resolveActivePublishShop({
          platform,
          detected: ctx,
          registeredShops: state.publishShops,
          urlHint: state.manualShopSelected ? '' : state.urlShopHint,
          lastConfirmed,
          prevActiveShop: state.activeShop,
          registerShop: (req) => registerPublishShopViaSw(req),
          saveLastConfirmed: (shop) => writeLastConfirmedShop(platform, shop),
        });
        state.publishShops = res.shops;
        state.promoCandidates = normalizePromoCandidates(state.promoCandidates, res.shops, platform);
        if (res.autoRegistered && res.shop) {
          pushLog({
            tier: '店铺登记',
            step: '自动登记',
            message: `已自动登记当前登录店铺「${res.shop.shop_name}」`,
            tone: 'ok',
          });
        }
        if (res.shop) {
          const changed = getActiveShopId() !== res.shop.shop_id;
          if (changed || reason === 'init') {
            await applyActiveShopSwitch(res.shop, {
              source: res.source,
              warning: res.warning,
              reloadPack: reason !== 'init',
            });
          } else if (res.warning) {
            pushLog({ tier: '防跨店提醒', step: '店铺校验', message: res.warning, tone: 'warn' });
          }
        } else if (reason === 'init') {
          state.activeShop = null;
          state.shopSource = 'none';
          updateBarTitle();
          if (res.warning) {
            pushLog({ tier: '店铺校验', step: '店铺识别', message: res.warning, tone: 'warn' });
          }
          renderBar();
        }
        return state.activeShop;
      } catch (err) {
        pushLog({
          tier: '店铺加载',
          step: '店铺列表',
          message: `获取发布店铺列表失败：${String(err?.message || err)}`,
          tone: 'warn',
        });
        return state.activeShop;
      } finally {
        state.shopSyncInFlight = false;
        shopSwitcher?.refreshPopover?.();
      }
    }

    async function handleCreateOrImportShop({ shop_name, platform_shop_id = '' }) {
      const createdRaw = await registerPublishShopViaSw({ shop_name, platform_shop_id });
      const created = normalizePublishShop(createdRaw?.shop ?? createdRaw, platform);
      if (!created) {
        throw new Error('后端未返回有效的店铺记录');
      }
      await loadRegisteredPublishShops();
      await applyActiveShopSwitch(created, { source: 'manual', reloadPack: true });
    }

    shopSwitcher = createShopSwitcherController({
      shadow: bar.shadow,
      el,
      platformLabel: platformInfo.label,
      getState: () => ({
        activeShop: state.activeShop,
        publishShops: state.publishShops,
        promoCandidates: state.promoCandidates,
        detectedShopName: state.detectedShopName,
        shopSource: state.shopSource,
      }),
      onSelectShop: (shop) => applyActiveShopSwitch(shop, { source: 'manual', reloadPack: true }),
      onCreateShop: (payload) => handleCreateOrImportShop(payload),
      onImportPromoCandidate: (cand) =>
        handleCreateOrImportShop({
          shop_name: cand.shop_name,
          platform_shop_id: cand.shop_id || '',
        }),
    });

    function getCurrentReadiness(metrics = gate.getMetrics(getRiskShopKey())) {
      return resolvePublishReadiness({
        selectedCoreId: state.selectedCoreId,
        pack: state.pack,
        packStatus: state.packStatus,
        mappingsBySha: state.mappingsBySha,
        mappingsError: state.mappingsError,
        readOnlyLocked: state.readOnlyLocked,
        riskBroken: Boolean(state.riskBroken || metrics?.broken),
        running: state.running,
        paused: state.paused,
        errorMessage: state.packError || state.mappingsError,
      });
    }

    function openMaterialSpaceTab(targetSpace = 'image') {
      const base =
        targetSpace === 'video' && platformInfo.videoSpace
          ? platformInfo.videoSpace
          : platformInfo.materialSpace;
      const targetUrl = buildShopScopedUrl(base, {
        coreId: state.selectedCoreId,
        platform,
        shopId: getActiveShopId(),
      });
      if (!targetUrl) return;
      sendSwMessage({ type: MSG.OPEN_URL_TAB, url: targetUrl });
    }

    function openDashboardPackTab() {
      const hash = state.selectedCoreId
        ? `#product/${encodeURIComponent(state.selectedCoreId)}/packs/${encodeURIComponent(platform)}`
        : '';
      sendSwMessage({ type: MSG.OPEN_DASHBOARD, hash });
    }

    async function loadSelectedPack(coreId) {
      const nextCoreId = String(coreId || '').trim();
      const seq = ++state.loadSeq;
      state.selectedCoreId = nextCoreId;
      state.pack = null;
      state.mappings = [];
      state.mappingsBySha = new Map();
      state.diffReport = null;
      state.packError = '';
      state.mappingsError = '';

      if (!nextCoreId) {
        state.packStatus = 'unselected';
        renderBar();
        return;
      }

      state.packStatus = 'loading';
      renderBar();

      const activeShopId = getActiveShopId();
      let packResp;
      try {
        packResp = await sendSwMessage({
          type: MSG.PACK_LATEST,
          core_id: nextCoreId,
          platform,
          ...(activeShopId ? { shop_id: activeShopId } : {}),
        });
      } catch (err) {
        packResp = { ok: false, error: String(err?.message || err) };
      }
      if (seq !== state.loadSeq) return;

      if (packResp?.ok === false) {
        state.pack = null;
        state.packStatus = 'fetch_error';
        state.packError = String(packResp.error || '加载资料包失败');
        pushLog({
          tier: '只读',
          step: '加载资料包',
          message: `加载 ${platformInfo.label} 资料包失败：${state.packError}`,
          tone: 'danger',
        });
        renderBar();
        return;
      }

      if (!hasCompiledPackResponse(packResp)) {
        state.pack = null;
        state.packStatus = 'pack_missing';
        pushLog({
          tier: '只读',
          step: '加载资料包',
          message: `未找到 ${platformInfo.label} 资料包（未生成），请先在资料库手动整理打包`,
          tone: 'warn',
        });
        renderBar();
        return;
      }

      const normalizedPack = normalizePack(packResp);

      // 严格优先当前店铺的 active_shop_binding；未确认店铺时绝不向后端发送占位 shop_id
      let resolvedFolder = extractEffectivePackFolder(
        packResp,
        normalizeFolderPath,
        isMatchableFolder,
        extractActiveShopBinding,
        activeShopId,
      );
      const resolvedVideoFolder =
        platform === 'tb'
          ? extractEffectiveVideoFolder(
              packResp,
              normalizeTbVideoFolder,
              isMatchableFolder,
              extractActiveShopBinding,
              activeShopId,
            )
          : '';
      if (!activeShopId) {
        state.pack = normalizedPack;
        state.packStatus = 'ready';
        state.mappings = [];
        state.mappingsBySha = new Map();
        state.pack.folderName = resolvedFolder;
        state.pack.videoFolderName = resolvedVideoFolder;
        pushLog({
          tier: '请先选择店铺',
          step: '加载资料包',
          message: `已加载 ${state.pack.coreId} v${state.pack.packVersion}，请先在顶条选择或新建发布店铺后再查询映射与填充`,
          tone: 'warn',
        });
        renderBar();
        return;
      }
      let mapResp;
      try {
        mapResp = await sendSwMessage({
          type: MSG.MATERIAL_MAPPINGS_GET,
          platform,
          shop_id: activeShopId,
          core_id: nextCoreId,
          ...(resolvedFolder ? { folder_name: resolvedFolder } : {}),
          ...(resolvedVideoFolder ? { video_folder_name: resolvedVideoFolder } : {}),
        });
      } catch (err) {
        mapResp = { ok: false, error: String(err?.message || err) };
      }
      if (seq !== state.loadSeq) return;

      if (mapResp?.ok === false) {
        state.pack = normalizedPack;
        state.packStatus = 'ready';
        state.mappings = [];
        state.mappingsBySha = new Map();
        state.mappingsError = String(mapResp.error || '加载素材空间映射失败');
        state.pack.folderName = resolvedFolder || normalizedPack.model || '';
        state.pack.videoFolderName = resolvedVideoFolder;
        pushLog({
          tier: '只读',
          step: '加载资料包',
          message: `已加载 ${state.pack.coreId} v${state.pack.packVersion}，但素材空间映射查询失败：${state.mappingsError}`,
          tone: 'warn',
        });
        renderBar();
        return;
      }

      state.pack = normalizedPack;
      state.packStatus = 'ready';
      const rawMappings = mapResp?.data ?? mapResp;
      state.mappings = Array.isArray(rawMappings)
        ? rawMappings
        : (Array.isArray(rawMappings?.mappings) ? rawMappings.mappings : (Array.isArray(rawMappings?.items) ? rawMappings.items : []));
      state.mappingsBySha = indexMappingsBySha(state.mappings);

      if (!resolvedFolder) {
        const mappedFolder = state.mappings
          .filter((m) => platform !== 'tb' || String(m?.media_scope ?? m?.mediaScope ?? '').toLowerCase() !== 'video')
          .map((m) => normalizeFolderPath(m?.folder_name ?? m?.folderName ?? ''))
          .find((f) => f && isMatchableFolder(f));
        resolvedFolder = mappedFolder || state.pack.model || '';
      }
      state.pack.folderName = resolvedFolder;
      state.pack.videoFolderName = resolvedVideoFolder;

      const folderLogText =
        platform === 'tb' && resolvedVideoFolder
          ? `图片目录 ${state.pack.folderName || '未设置'} · 视频目录 ${resolvedVideoFolder}`
          : `核心目录 ${state.pack.folderName || '未设置'}`;
      pushLog({
        tier: '只读',
        step: '加载资料包',
        message: `已加载 ${state.pack.coreId} v${state.pack.packVersion}（SKU ${state.pack.skus.length} 条 · 素材 ${state.pack.allMaterials.length} 项 · ${folderLogText} · 已映射 ${state.mappings.length} 项）`,
        tone: 'ok',
      });
      renderBar();
    }

    async function waitWhilePaused() {
      while (state.paused && !state.stopRequested && !state.riskBroken) {
        await new Promise((r) => setTimeout(r, 150));
      }
    }

    function waitForSkipDecision(stepLabel) {
      state.waitingSkipLabel = stepLabel;
      state.activeTab = 'log';
      bar.setDrawerSize('compact');
      renderDrawer();
      bar.toggleDrawer(true, { force: true });
      return new Promise((resolve) => {
        state.waitingSkipResolve = resolve;
      });
    }

    async function runSingleModule(moduleKey, { inSequence = false } = {}) {
      if (state.readOnlyLocked) {
        pushLog({ tier: '只读锁', step: moduleKey, message: state.lockReason || '在售/审核中商品禁止写入', tone: 'danger' });
        return { ok: false, locked: true };
      }
      const activeShopId = getActiveShopId();
      if (!activeShopId) {
        pushLog({ tier: '请先选择店铺', step: moduleKey, message: '未确认当前发布店铺，已拦截填充操作，请先选择店铺', tone: 'warn' });
        return { ok: false, shopUnconfirmed: true };
      }
      if (state.riskBroken || !state.pack) return { ok: false };
      const riskKey = getRiskShopKey();

      const started = performance.now();
      const labels = {
        basic: { name: '① 基础信息', tier: '本地快填' },
        skus: { name: '② SKU与价库', tier: '本地快填' },
        images: { name: '③ 空间选图', tier: '空间交互' },
        videos: { name: '④ 空间视频', tier: '空间交互' },
      };
      const meta = labels[moduleKey] || { name: moduleKey, tier: '本地快填' };

      try {
        let res = null;
        if (moduleKey === 'basic') {
          res = await adapter.fillBasic(document, state.pack, gate, riskKey);
        } else if (moduleKey === 'skus') {
          res = await adapter.fillSkus(document, state.pack, gate, riskKey);
        } else if (moduleKey === 'images') {
          res = await adapter.injectImagesFromSpace(document, state.pack, state.mappings, gate, riskKey);
        } else if (moduleKey === 'videos') {
          res = await adapter.injectVideosFromSpace(document, state.pack, state.mappings, gate, riskKey);
        }

        // 若本次空间选图/选视频成功命中了远端素材（或检测到页面已填好），自动把未入库的远端映射回填到本地 SQLite，实时刷新顶条就绪状态
        if (Array.isArray(res?.matchedMappings) && res.matchedMappings.length > 0 && activeShopId) {
          let savedAny = false;
          for (const m of res.matchedMappings) {
            const sha = String(m?.sha256 || '').toLowerCase();
            if (!sha || state.mappingsBySha.has(sha)) continue;
            const isVidMapping =
              moduleKey === 'videos' ||
              isVideoAssetItem({ role: m.role || '', filename: m.remoteName || m.filename || '' });
            const mappingScope = platform === 'tb' ? (isVidMapping ? 'video' : 'image') : 'all';
            // 淘宝已锁定 videoFolderName 时写入扁平视频目录；未锁定时沿用完整 folderName 以免 v2 等末级被孤立
            const canonicalFolder =
              platform === 'tb' && isVidMapping
                ? (state.pack.videoFolderName
                    ? normalizeTbVideoFolder(state.pack.videoFolderName)
                    : normalizeFolderPath(state.pack.folderName || m.folderName || ''))
                : normalizeFolderPath(state.pack.folderName || m.folderName || '');
            const saveResp = await sendSwMessage({
              type: MSG.MATERIAL_MAPPINGS_SAVE,
              platform,
              shop_id: activeShopId,
              core_id: state.pack.coreId,
              folder_name: canonicalFolder,
              media_scope: mappingScope,
              local_sha256: sha,
              role: m.role || (isVidMapping ? 'video' : 'main'),
              remote_id: m.remoteId || m.remoteName || sha.slice(0, 16),
              remote_name: m.remoteName || '',
              remote_url: m.remoteUrl || '',
            });
            if (saveResp?.ok === false) {
              pushLog({
                tier: '映射同步',
                step: meta.name,
                message: `补记远端映射失败（${m.remoteName || sha.slice(0, 8)}）：${saveResp.error || 'save_mapping_failed'}`,
                tone: 'warn',
              });
              continue;
            }
            const entry = {
              local_sha256: sha,
              role: m.role || (isVidMapping ? 'video' : 'main'),
              folder_name: canonicalFolder,
              media_scope: mappingScope,
              remote_id: m.remoteId || m.remoteName || sha.slice(0, 16),
              remote_name: m.remoteName || '',
              remote_url: m.remoteUrl || '',
            };
            state.mappings.push(entry);
            state.mappingsBySha.set(sha, {
              sha256: sha,
              role: entry.role,
              folderName: entry.folder_name,
              mediaScope: mappingScope,
              remoteId: entry.remote_id,
              remoteName: entry.remote_name,
              remoteUrl: entry.remote_url,
            });
            savedAny = true;
          }
          if (savedAny) {
            renderBar();
          }
        }

        const elapsedMs = Math.round(performance.now() - started);
        if (res?.locked) {
          state.readOnlyLocked = true;
          state.lockReason = res.reason || '在售/审核中商品已锁定只读';
          pushLog({ tier: '只读锁', step: meta.name, message: state.lockReason, elapsedMs, tone: 'danger' });
          renderBar();
          return res;
        }

        const ROLE_ZH = {
          main: '主图',
          main_3x4: '3:4主图',
          sku: 'SKU图',
          detail: '详情图',
          video: '主图视频',
          title: '商品标题',
          brand: '品牌',
          model: '型号/货号',
        };
        const hasBlockingMiss =
          Boolean(res?.needsHuman) ||
          (Array.isArray(res?.steps) && res.steps.some((s) => Boolean(s.needsHuman)));
        const skippedAlreadyFilled = Array.isArray(res?.steps)
          ? res.steps
              .filter((s) => s.alreadyFilled && !s.needsHuman)
              .map((s) => `${s.label || ROLE_ZH[s.role] || s.role}(${s.selectedCount ?? 0})`)
          : [];
        const skippedOptional = Array.isArray(res?.steps)
          ? res.steps
              .filter((s) => s.skipped && !s.alreadyFilled && !s.needsHuman)
              .map((s) => s.label || ROLE_ZH[s.role] || s.role || s.field)
          : [];

        if (res?.ok && res?.skipped) {
          pushLog({
            tier: meta.tier,
            step: meta.name,
            message: `${meta.name}：${res.reason || '无可填充项（已跳过）'}`,
            elapsedMs,
            tone: res?.alreadyFilled ? 'ok' : 'neutral',
          });
        } else if (res?.ok) {
          const hints = [];
          if (res?.reason) {
            hints.push(String(res.reason));
          } else {
            if (skippedAlreadyFilled.length) {
              hints.push(`已绕过已存在且数量一致项：${skippedAlreadyFilled.join('、')}`);
            }
            if (skippedOptional.length) {
              hints.push(`已跳过未出现选填项：${skippedOptional.join('、')}`);
            }
          }
          const optHint = hints.length ? `（${hints.join('；')}）` : '';
          pushLog({
            tier: meta.tier,
            step: meta.name,
            message: `${meta.name} 执行完成${optHint}`,
            elapsedMs,
            tone: 'ok',
          });
        } else if (hasBlockingMiss) {
          const missSteps = Array.isArray(res?.steps) ? res.steps.filter((s) => s.needsHuman) : [];
          const missFields = missSteps
            .map((s) => s.label || ROLE_ZH[s.role] || ROLE_ZH[s.field] || s.role || s.field)
            .filter(Boolean)
            .join('、');
          const stepReasons = missSteps
            .map((s) => {
              const name = s.label || ROLE_ZH[s.role] || ROLE_ZH[s.field] || s.role || s.field || '';
              const r = String(s.reason || '').trim();
              if (!r) return '';
              return name && !r.includes(name) ? `${name}：${r}` : r;
            })
            .filter(Boolean);
          const detailReason =
            res?.reason ||
            stepReasons.join('；') ||
            '未命中对应页面控件，请在页面手工补完对应项';
          pushLog({
            tier: meta.tier,
            step: meta.name,
            message: `需人工补完${missFields ? `（${missFields}）` : ''}：${detailReason}`,
            elapsedMs,
            tone: 'warn',
            needsHuman: true,
          });
          if (inSequence && !state.stopRequested) {
            state.waitingSkipDetail = `${missFields ? `【${missFields}】` : ''}${detailReason}`;
            const action = await waitForSkipDecision(meta.name);
            state.waitingSkipDetail = '';
            if (action === 'stop') {
              state.stopRequested = true;
            }
          }
        } else {
          const warnDetail = Array.isArray(res?.warnings) && res.warnings.length ? res.warnings.join('；') : '';
          pushLog({
            tier: meta.tier,
            step: meta.name,
            message: res?.reason || warnDetail || `${meta.name} 部分未通过，请查看回读 Diff`,
            elapsedMs,
            tone: 'warn',
          });
        }

        return res;
      } catch (err) {
        const elapsedMs = Math.round(performance.now() - started);
        if (err instanceof RiskBreakerError) {
          state.riskBroken = true;
          state.riskReason = err.reason;
          pushLog({ tier: '风控熔断', step: meta.name, message: err.message, elapsedMs, tone: 'danger' });
        } else {
          pushLog({ tier: meta.tier, step: meta.name, message: String(err?.message || err), elapsedMs, tone: 'danger' });
        }
        renderBar();
        return { ok: false, error: err };
      }
    }

    const PUBLISH_STEP_NAMES = {
      basic: '基础信息',
      skus: 'SKU与价库',
      images: '空间选图',
      videos: '空间视频',
    };

    async function recordPublishFillUpload({ steps, totalSteps, failedCount = 0, status = 'completed', summary = '' }) {
      if (!state.pack?.coreId) return;
      const activeShopId = getActiveShopId();
      const activeShopName = getActiveShopName();
      if (!activeShopId) return;
      const stepItems = Array.isArray(steps) ? steps : [];
      if (stepItems.length === 0 && Number(failedCount) <= 0) return;
      let remoteGoodsId = '';
      try {
        const extracted = adapter.extractReceipt(document, location.href);
        remoteGoodsId = String(extracted?.goodsId || extracted?.draftId || '').trim();
      } catch {
        // 忽略页面只读探测瞬时异常，不影响记录填充事件
      }
      const resp = await sendSwMessage({
        type: MSG.PACK_UPLOAD_RECORD,
        core_id: state.pack.coreId,
        platform,
        upload_type: 'publish_fill',
        shop_id: activeShopId,
        shop_name: activeShopName,
        folder_name: normalizeFolderPath(state.pack.folderName || ''),
        ...(platform === 'tb' && state.pack.videoFolderName
          ? { video_folder_name: normalizeTbVideoFolder(state.pack.videoFolderName) }
          : {}),
        pack_id: state.pack.packId || '',
        core_revision: state.pack.coreRevision || 0,
        pack_manifest_sha256: state.pack.manifestSha256 || '',
        uploaded_count: stepItems.length,
        total_count: Math.max(stepItems.length, Number(totalSteps) || stepItems.length),
        failed_count: Number(failedCount) || 0,
        status,
        remote_goods_id: remoteGoodsId,
        page_url: location.href,
        summary,
        items: stepItems,
      });
      if (resp?.ok === false) {
        pushLog({
          tier: '上传记录',
          step: '发布页填充留痕',
          message: `归档填充记录失败：${resp.error || 'record_upload_failed'}`,
          tone: 'warn',
        });
      }
    }

    async function handleSingleAction(moduleKey) {
      if (!hasConfirmedShop()) {
        pushLog({ tier: '请先选择店铺', step: moduleKey, message: '请先在顶条选择或新建发布店铺后再执行填充', tone: 'warn' });
        return;
      }
      const actionStates = getPublishActionStates(getCurrentReadiness());
      if (actionStates[moduleKey] !== false) return;
      state.running = true;
      state.stopRequested = false;
      state.paused = false;
      state.activeTab = 'log';
      bar.setDrawerSize('compact');
      renderBar();
      try {
        const res = await runSingleModule(moduleKey, { inSequence: false });
        const stepLabel = PUBLISH_STEP_NAMES[moduleKey] || moduleKey;
        if (res?.ok && !res?.locked && !res?.skipped) {
          // 单步填充仅覆盖单个区块，记为 partial，避免误清除其他未填区块的更新提醒（整页同步由按序填充全通过或记录回执确认）
          await recordPublishFillUpload({
            steps: [{ step: moduleKey, label: stepLabel, status: 'completed' }],
            totalSteps: 1,
            failedCount: 0,
            status: 'partial',
            summary: `发布页单步填充：${stepLabel}`,
          });
        } else if (!res?.ok && !res?.locked && !res?.skipped) {
          await recordPublishFillUpload({
            steps: [],
            totalSteps: 1,
            failedCount: 1,
            status: 'failed',
            summary: `发布页单步填充失败：${stepLabel}`,
          });
        }
      } finally {
        state.running = false;
        renderBar();
      }
    }

    async function handleRunAll() {
      if (!hasConfirmedShop()) {
        pushLog({ tier: '请先选择店铺', step: '按序填充', message: '请先在顶条选择或新建发布店铺后再执行按序填充', tone: 'warn' });
        return;
      }
      const actionStates = getPublishActionStates(getCurrentReadiness());
      if (actionStates.runAll !== false) return;
      state.running = true;
      state.stopRequested = false;
      state.paused = false;
      state.activeTab = 'log';
      bar.setDrawerSize('compact');
      renderBar();

      const sequence = ['basic', 'skus', 'images', 'videos'];
      const stepNames = { images: '③ 空间选图', videos: '④ 空间视频' };
      const completedSteps = [];
      let failedSteps = 0;
      let skippedMissingMedia = 0;
      // 进入执行前快照分组就绪态（执行中 state.running 会让所有按钮暂时禁用）
      const startStates = getPublishActionStates({ ...getCurrentReadiness(), running: false });
      try {
        for (const stepKey of sequence) {
          await waitWhilePaused();
          if (state.stopRequested || state.riskBroken || state.readOnlyLocked) {
            pushLog({ tier: '流程控制', step: '按序填充', message: '已中止后续填充步骤', tone: 'warn' });
            break;
          }
          if ((stepKey === 'images' || stepKey === 'videos') && startStates[stepKey]) {
            const readinessNow = getCurrentReadiness();
            const groupMissing = readinessNow?.groups?.[stepKey]?.missing || 0;
            if (groupMissing > 0) {
              skippedMissingMedia += 1;
            }
            pushLog({
              tier: '流程控制',
              step: stepNames[stepKey],
              message:
                groupMissing > 0
                  ? `已跳过：该分组仍有 ${groupMissing} 项素材未上传至素材空间`
                  : '已跳过：资料包中无该类素材',
              tone: 'warn',
            });
            continue;
          }
          const stepRes = await runSingleModule(stepKey, { inSequence: true });
          if (stepRes?.ok && !stepRes?.locked) {
            if (!stepRes?.skipped || stepRes?.alreadyFilled) {
              completedSteps.push({
                step: stepKey,
                label: PUBLISH_STEP_NAMES[stepKey] || stepKey,
                status: 'completed',
              });
            }
          } else if (!stepRes?.locked) {
            failedSteps += 1;
          }
        }
        if (!state.stopRequested && !state.riskBroken && state.pack) {
          state.diffReport = adapter.readbackDiff(document, state.pack);
          pushLog({
            tier: 'L1 只读核对',
            step: '自动回读 Diff',
            message: `核对完成：一致 ${state.diffReport.summary.matched}/${state.diffReport.summary.total}（差异 ${state.diffReport.summary.mismatched} · 缺失 ${state.diffReport.summary.missing}）`,
            tone: state.diffReport.ok ? 'ok' : 'warn',
          });
        }
        if ((completedSteps.length > 0 || failedSteps > 0) && !state.readOnlyLocked) {
          const stepText = completedSteps.map((s) => s.label).join(' / ');
          const isPartial =
            failedSteps > 0 || skippedMissingMedia > 0 || state.stopRequested || state.riskBroken;
          const status = completedSteps.length === 0 ? 'failed' : (isPartial ? 'partial' : 'completed');
          const notes = [];
          if (state.diffReport?.summary) {
            notes.push(`核对一致 ${state.diffReport.summary.matched}/${state.diffReport.summary.total}`);
          }
          if (skippedMissingMedia > 0) {
            notes.push(`跳过 ${skippedMissingMedia} 项待补传媒体分组`);
          }
          const noteSuffix = notes.length > 0 ? `（${notes.join('，')}）` : '';
          await recordPublishFillUpload({
            steps: completedSteps,
            totalSteps: completedSteps.length + failedSteps + skippedMissingMedia,
            failedCount: failedSteps,
            status,
            summary:
              completedSteps.length > 0
                ? `发布页按序填充：${stepText}${noteSuffix}`
                : `发布页按序填充失败（失败 ${failedSteps} 项）`,
          });
        }
      } finally {
        state.running = false;
        state.paused = false;
        state.waitingSkipResolve = null;
        state.waitingSkipLabel = '';
        renderBar();
      }
    }

    function handleReadbackDiff() {
      const actionStates = getPublishActionStates(getCurrentReadiness());
      if (actionStates.diff) return;
      const started = performance.now();
      state.diffReport = adapter.readbackDiff(document, state.pack);
      const elapsedMs = Math.round(performance.now() - started);
      state.activeTab = 'diff';
      pushLog({
        tier: 'L1 只读核对',
        step: '回读核对 Diff',
        message: `一致 ${state.diffReport.summary.matched}/${state.diffReport.summary.total} · 差异 ${state.diffReport.summary.mismatched} · 缺失 ${state.diffReport.summary.missing}`,
        elapsedMs,
        tone: state.diffReport.ok ? 'ok' : 'warn',
      });
      bar.setDrawerSize('wide');
      renderDrawer();
      bar.toggleDrawer(true, { force: true });
    }

    async function handleRecordReceipt() {
      if (state.recordingReceipt) return;
      const activeShopId = getActiveShopId();
      const activeShopName = getActiveShopName();
      if (!activeShopId) {
        pushLog({ tier: '请先选择店铺', step: '记录草稿回执', message: '未确认当前发布店铺，已拦截回执上报', tone: 'warn' });
        return;
      }
      const actionStates = getPublishActionStates(getCurrentReadiness());
      if (actionStates.receipt) return;
      state.recordingReceipt = true;
      renderBar();
      try {
        const receipt = adapter.extractReceipt(document, location.href);
        const targetMode = platform === 'tb' ? 'warehouse' : platform === 'jd' ? 'not_onsale' : 'draft';
        const resp = await sendSwMessage({
          type: MSG.PUBLICATION_RECEIPT_SAVE,
          platform,
          core_id: state.pack.coreId,
          pack_id: state.pack.packId || '',
          core_revision: state.pack.coreRevision || 0,
          pack_manifest_sha256: state.pack.manifestSha256 || '',
          shop_id: activeShopId,
          shop_name: activeShopName,
          folder_name: normalizeFolderPath(state.pack.folderName || ''),
          ...(platform === 'tb' && state.pack.videoFolderName
            ? { video_folder_name: normalizeTbVideoFolder(state.pack.videoFolderName) }
            : {}),
          target_mode: targetMode,
          remote_goods_id: String(receipt.goodsId || receipt.draftId || ''),
          page_url: receipt.pageUrl || location.href,
          diff_summary: state.diffReport?.summary || {},
        });
        state.lastReceipt = receipt;
        pushLog({
          tier: '被动回执',
          step: '记录草稿回执',
          message:
            resp?.ok === false
              ? `回执上报失败: ${resp.error || 'unknown'}`
              : `已归档草稿回执（draftId=${receipt.draftId || '-'} · goodsId=${receipt.goodsId || '-'}）`,
          tone: resp?.ok === false ? 'warn' : 'ok',
        });
      } finally {
        state.recordingReceipt = false;
        renderBar();
      }
    }

    async function handleManualRiskReset() {
      if (state.resettingRisk) return;
      state.resettingRisk = true;
      renderBar();
      const riskKey = getRiskShopKey();
      try {
        await sendSwMessage({ type: MSG.RISK_RESET_MANUAL, shopKey: riskKey, platform });
        gate.resetBreakerManual(riskKey);
        sentinel.reset();
        state.riskBroken = false;
        state.riskReason = '';
        pushLog({ tier: '人工恢复', step: '解除熔断', message: '已由人工确认解除风控熔断', tone: 'ok' });
      } finally {
        state.resettingRisk = false;
        renderBar();
      }
    }

    function renderLogTab(metrics) {
      const skipBar = state.waitingSkipResolve
        ? el(
            'div',
            { className: 'sp-pub-log-item warn', style: { justifyContent: 'space-between' } },
            el(
              'span',
              null,
              state.waitingSkipDetail
                ? `步骤「${state.waitingSkipLabel}」需人工补完：${state.waitingSkipDetail}`
                : `步骤「${state.waitingSkipLabel}」部分字段需人工补完，已暂停等待确认`,
            ),
            el(
              'div',
              { className: 'sp-pub-row' },
              el(
                'button',
                {
                  className: 'sp-pub-btn primary',
                  onClick: () => {
                    const r = state.waitingSkipResolve;
                    state.waitingSkipResolve = null;
                    state.waitingSkipLabel = '';
                    r?.('skip');
                    renderDrawer();
                  },
                },
                '跳过本步继续',
              ),
              el(
                'button',
                {
                  className: 'sp-pub-btn danger',
                  onClick: () => {
                    const r = state.waitingSkipResolve;
                    state.waitingSkipResolve = null;
                    state.waitingSkipLabel = '';
                    r?.('stop');
                    renderDrawer();
                  },
                },
                '中止',
              ),
            ),
          )
        : null;

      const alertLogs = state.logs.filter((e) => e.tone === 'warn' || e.tone === 'danger' || e.needsHuman);
      const visibleLogs = state.logFilter === 'alerts' ? alertLogs : state.logs;

      return el(
        'div',
        { className: 'sp-pub-drawer' },
        el(
          'div',
          { className: 'sp-pub-row', style: { justifyContent: 'space-between', width: '100%' } },
          el(
            'div',
            { className: 'sp-pub-row' },
            el(
              'button',
              {
                type: 'button',
                className: `sp-pub-filter-btn ${state.logFilter === 'all' ? 'active' : ''}`,
                onClick: () => {
                  state.logFilter = 'all';
                  renderDrawer();
                },
              },
              `全部 (${state.logs.length})`,
            ),
            el(
              'button',
              {
                type: 'button',
                className: `sp-pub-filter-btn ${state.logFilter === 'alerts' ? 'active' : ''}`,
                onClick: () => {
                  state.logFilter = 'alerts';
                  renderDrawer();
                },
              },
              `异常 (${alertLogs.length})`,
            ),
          ),
          el(
            'span',
            {
              className: `sp-pub-pill ${metrics.broken ? 'danger' : 'ok'}`,
              title: metrics.broken ? `熔断：${metrics.breakReason}` : '被动风控哨兵实时监控中',
            },
            metrics.broken
              ? `熔断：${metrics.breakReason}`
              : '哨兵监控中',
          ),
        ),
        skipBar,
        el(
          'div',
          { className: 'sp-pub-log-list' },
          visibleLogs.length === 0
            ? el(
                'div',
                { className: 'sp-pub-log-item' },
                state.logFilter === 'alerts'
                  ? '暂无异常或需人工补完日志。'
                  : '暂无执行记录。选择资料包后可分模块填充或点「回读核对 Diff」。',
              )
            : visibleLogs.map((entry) =>
                el(
                  'div',
                  { className: `sp-pub-log-item ${entry.tone}` },
                  el(
                    'div',
                    { className: 'sp-pub-log-head' },
                    el('span', { className: 'sp-pub-log-time' }, entry.ts),
                    el('span', { className: 'sp-pub-log-step' }, entry.step),
                    entry.elapsedMs > 0
                      ? el('span', { className: 'sp-pub-log-elapsed' }, `${entry.elapsedMs}ms`)
                      : null,
                  ),
                  el('div', { className: 'sp-pub-log-msg' }, entry.message),
                ),
              ),
        ),
      );
    }

    function renderDiffTab() {
      if (!state.diffReport) {
        return el(
          'div',
          { className: 'sp-pub-log-item' },
          '尚未执行回读核对。点击顶条「回读核对 Diff」可随时纯只读比对资料包预期值与页面当前值。',
        );
      }
      const { summary, items } = state.diffReport;
      const statusText = { match: '一致', mismatch: '差异', missing: '缺失' };
      const statusClass = {
        match: 'sp-pub-diff-match',
        mismatch: 'sp-pub-diff-mismatch',
        missing: 'sp-pub-diff-missing',
      };

      return el(
        'div',
        { className: 'sp-pub-drawer' },
        el(
          'div',
          { className: 'sp-pub-row' },
          el('span', { className: 'sp-pub-pill ok' }, `一致 ${summary.matched}`),
          el('span', { className: 'sp-pub-pill danger' }, `差异 ${summary.mismatched}`),
          el('span', { className: 'sp-pub-pill warn' }, `缺失 ${summary.missing}`),
        ),
        el(
          'div',
          { className: 'sp-pub-diff-wrap' },
          el(
            'table',
            { className: 'sp-pub-diff-table' },
            el(
              'thead',
              null,
              el(
                'tr',
                null,
                el('th', null, '核对字段'),
                el('th', null, '资料包预期值'),
                el('th', null, '页面当前实际值'),
                el('th', null, '状态'),
              ),
            ),
            el(
              'tbody',
              null,
              ...items.map((item) =>
                el(
                  'tr',
                  null,
                  el('td', null, item.label),
                  el('td', { style: { fontFamily: 'var(--sp-mono)' } }, item.expected || '—'),
                  el('td', { style: { fontFamily: 'var(--sp-mono)' } }, item.actual || '—'),
                  el('td', { className: statusClass[item.status] || '' }, statusText[item.status] || item.status),
                ),
              ),
            ),
          ),
        ),
      );
    }

    function renderDrawer() {
      const metrics = gate.getMetrics(getRiskShopKey());
      const tabHeader = el(
        'div',
        { className: 'sp-pub-tabs' },
        el(
          'div',
          { className: 'sp-pub-row' },
          el(
            'button',
            {
              className: `sp-pub-btn ${state.activeTab === 'log' ? 'tab-active' : ''}`,
              onClick: () => {
                state.activeTab = 'log';
                bar.setDrawerSize('compact');
                renderDrawer();
              },
            },
            '执行日志',
          ),
          el(
            'button',
            {
              className: `sp-pub-btn ${state.activeTab === 'diff' ? 'tab-active' : ''}`,
              onClick: () => {
                state.activeTab = 'diff';
                bar.setDrawerSize('wide');
                renderDrawer();
              },
            },
            '回读核对 Diff',
          ),
        ),
        el('span', { className: 'sp-pub-pill' }, `人工终点：${platformInfo.endpointNote}`),
      );

      const tabBody = state.activeTab === 'diff' ? renderDiffTab() : renderLogTab(metrics);

      const footer = el(
        'div',
        { className: 'sp-pub-footer' },
        el('span', null, `请核对后人工点击「${platformInfo.endpointNote}」，严禁自动上架`),
      );

      bar.setDrawerContent(el('div', { className: 'sp-pub-drawer' }, tabHeader, tabBody, footer));
    }

    function renderBar() {
      const metrics = gate.getMetrics(getRiskShopKey());
      const shopConfirmed = hasConfirmedShop();
      const readiness = getCurrentReadiness(metrics);
      const rawActionStates = getPublishActionStates(readiness);
      // 未确认真实发布店铺前，强拦截一切写入/填充/回执动作
      const actionStates = shopConfirmed
        ? rawActionStates
        : {
            ...rawActionStates,
            basic: true,
            skus: true,
            images: true,
            videos: true,
            runAll: true,
            receipt: true,
          };
      const topBadge = getTopBadgeSpec(readiness, {
        listingStateLabel: getListingStateLabel(ctx.listingState),
        riskReason: state.riskReason || metrics.breakReason,
      });

      // 状态 1：风控熔断态（最高阻断）
      if (readiness.riskBroken) {
        const riskBannerText = '检测到风控/验证信号，已立即停止全部填充，严禁自动刷新或重试';
        const drawerOpen = bar.isDrawerOpen();
        bar.setBadge(topBadge.text, topBadge.tone);
        bar.setMidContent(
          el('div', { className: 'sp-pub-lock-banner', title: riskBannerText }, riskBannerText),
        );
        bar.setActions(
          el('button', { className: 'sp-pub-btn danger', disabled: state.resettingRisk, onClick: handleManualRiskReset }, state.resettingRisk ? '解除中...' : '已完成验证，解除熔断'),
          el(
            'button',
            {
              className: `sp-pub-btn ${drawerOpen ? 'tab-active' : ''}`,
              'aria-expanded': drawerOpen ? 'true' : 'false',
              onClick: () => bar.toggleDrawer(undefined, { userInitiated: true }),
            },
            '日志',
          ),
        );
        renderDrawer();
        return;
      }

      // 状态 2：在售/审核中只读保护锁（禁止一切写入）
      if (readiness.readOnlyLocked) {
        const lockText = state.lockReason || '检测到当前为在售/审核中商品，已锁定只读防止误改';
        bar.setBadge(topBadge.text, topBadge.tone);
        bar.setMidContent(
          el('div', { className: 'sp-pub-lock-banner', title: lockText }, lockText),
        );
        bar.setActions(
          el('button', { className: 'sp-pub-btn', 'data-action': 'basic', disabled: actionStates.basic }, '① 基础信息'),
          el('button', { className: 'sp-pub-btn', 'data-action': 'skus', disabled: actionStates.skus }, '② SKU与价库'),
          el('button', { className: 'sp-pub-btn', 'data-action': 'images', disabled: actionStates.images }, '③ 空间选图'),
          el('button', { className: 'sp-pub-btn', 'data-action': 'videos', disabled: actionStates.videos }, '④ 空间视频'),
          el('button', { className: 'sp-pub-btn primary', 'data-action': 'run_all', disabled: actionStates.runAll }, '按序填充全部'),
          el('button', { className: 'sp-pub-btn', 'data-action': 'readback_diff', disabled: actionStates.diff, onClick: handleReadbackDiff }, '回读核对 Diff'),
        );
        renderDrawer();
        return;
      }

      // 正常作业态（新建 / 草稿）
      if (!shopConfirmed) {
        bar.setBadge('请先选择店铺', 'warn');
      } else {
        bar.setBadge(topBadge.text, topBadge.tone);
      }

      const shopTrigger = shopSwitcher.renderTrigger({
        activeShop: state.activeShop,
        shopSource: state.shopSource,
        disabled: state.running,
      });

      const selectedProd = state.products.find(
        (p) => String(p.core_id ?? p.coreId ?? '') === state.selectedCoreId,
      );
      const selectedProdTitle = selectedProd
        ? `${selectedProd.model_code || selectedProd.model || state.selectedCoreId} · ${selectedProd.title || state.selectedCoreId}`
        : '选择商品资料包';
      const selectEl = el(
        'select',
        {
          className: 'sp-pub-select',
          'aria-label': '选择商品资料包',
          title: selectedProdTitle,
          disabled: state.running,
          onChange: (ev) => loadSelectedPack(ev.target.value),
        },
        el('option', { value: '' }, state.products.length ? '选择资料包...' : '暂无可用资料包'),
        ...state.products.map((p) => {
          const cid = String(p.core_id ?? p.coreId ?? '');
          const missingPackHint = p.packs && p.packs[platform] == null ? ` (未生成${platformInfo.label}包)` : '';
          const fullTitle = `${p.model_code || p.model || cid} · ${String(p.title || cid)}${missingPackHint}`;
          const label = `${p.model_code || p.model || cid} · ${String(p.title || cid).slice(0, 16)}${missingPackHint}`;
          return el('option', { value: cid, title: fullTitle, selected: cid === state.selectedCoreId }, label);
        }),
      );

      const readinessBadge = renderReadinessPill(el, readiness, {
        platformLabel: platformInfo.label,
        hasVideoSpace: Boolean(platformInfo.videoSpace),
        onRetry: () => loadSelectedPack(state.selectedCoreId),
        onOpenDashboard: openDashboardPackTab,
        onOpenMaterialSpace: openMaterialSpaceTab,
      });

      bar.setMidContent(el('div', { className: 'sp-pub-bar-row' }, shopTrigger, selectEl, readinessBadge));

      const actionNodes = [
        el('button', { className: 'sp-pub-btn', 'data-action': 'basic', disabled: actionStates.basic, onClick: () => handleSingleAction('basic') }, '① 基础信息'),
        el('button', { className: 'sp-pub-btn', 'data-action': 'skus', disabled: actionStates.skus, onClick: () => handleSingleAction('skus') }, '② SKU与价库'),
        el('button', { className: 'sp-pub-btn', 'data-action': 'images', disabled: actionStates.images, onClick: () => handleSingleAction('images') }, '③ 空间选图'),
        el('button', { className: 'sp-pub-btn', 'data-action': 'videos', disabled: actionStates.videos, onClick: () => handleSingleAction('videos') }, '④ 空间视频'),
        el('button', { className: 'sp-pub-btn primary', 'data-action': 'run_all', disabled: actionStates.runAll, onClick: handleRunAll }, '按序填充全部'),
      ];

      if (state.running) {
        actionNodes.push(
          el(
            'button',
            {
              className: 'sp-pub-btn warn',
              onClick: () => {
                state.paused = !state.paused;
                pushLog({ tier: '流程控制', step: state.paused ? '暂停' : '继续', message: state.paused ? '已暂停队列' : '继续执行', tone: 'warn' });
                renderBar();
              },
            },
            state.paused ? '继续' : '暂停',
          ),
        );
        actionNodes.push(
          el(
            'button',
            {
              className: 'sp-pub-btn danger',
              onClick: () => {
                state.stopRequested = true;
                state.paused = false;
                if (state.waitingSkipResolve) {
                  state.waitingSkipResolve('stop');
                  state.waitingSkipResolve = null;
                }
                pushLog({ tier: '流程控制', step: '急停', message: '用户触发急停', tone: 'danger' });
                renderBar();
              },
            },
            '急停',
          ),
        );
      }

      const unreadAlerts = bar.getAlertCount();
      const drawerOpen = bar.isDrawerOpen();
      actionNodes.push(
        el('button', { className: 'sp-pub-btn', 'data-action': 'readback_diff', disabled: actionStates.diff, onClick: handleReadbackDiff }, '回读核对 Diff'),
        el('button', { className: 'sp-pub-btn', 'data-action': 'record_receipt', disabled: actionStates.receipt || state.recordingReceipt, onClick: handleRecordReceipt }, state.recordingReceipt ? '记录中...' : '记录草稿回执'),
        el(
          'button',
          {
            className: `sp-pub-btn ${drawerOpen ? 'tab-active' : ''}`,
            'aria-expanded': drawerOpen ? 'true' : 'false',
            onClick: () => {
              bar.setDrawerSize(state.activeTab === 'diff' ? 'wide' : 'compact');
              bar.toggleDrawer(undefined, { userInitiated: true });
            },
          },
          '日志',
          unreadAlerts > 0 ? el('span', { className: 'sb-alert-pill' }, String(unreadAlerts)) : null,
        ),
      );

      bar.setActions(...actionNodes);
      renderDrawer();
    }

    // 先解析/确认发布店铺，再加载风控状态与资料包，杜绝发送占位 shop_id
    await syncPublishShop({ reason: 'init', reloadShops: true });

    // 启动同步 SW 全局熔断状态
    const initialRiskKey = getRiskShopKey();
    const riskResp = await sendSwMessage({ type: MSG.RISK_GET_STATE, shopKey: initialRiskKey, platform });
    if (riskResp?.broken || riskResp?.data?.broken) {
      state.riskBroken = true;
      state.riskReason = riskResp.reason || riskResp.data?.reason || '该店铺处于全局风控熔断态';
      gate.tripBreaker(initialRiskKey, state.riskReason);
    }

    // 加载资料库列表
    const prodResp = await sendSwMessage({ type: MSG.PRODUCTS_LIST, platform });
    const rawList = Array.isArray(prodResp?.data)
      ? prodResp.data
      : (Array.isArray(prodResp)
        ? prodResp
        : (prodResp?.data?.items ?? prodResp?.data?.products ?? prodResp?.items ?? prodResp?.products ?? []));
    state.products = Array.isArray(rawList) ? rawList : [];

    let lastMappingsSyncAt = 0;
    async function refreshMappingsOnly() {
      if (state.running || !state.selectedCoreId || !state.pack) return;
      const activeShopId = getActiveShopId();
      if (!activeShopId) return;
      const now = Date.now();
      if (now - lastMappingsSyncAt < 1200) return;
      lastMappingsSyncAt = now;
      const seq = state.loadSeq;
      const coreId = state.selectedCoreId;
      refreshPageContext({ rerender: false });
      const prevFolder = normalizeFolderPath(state.pack.folderName || '');
      const prevVideoFolder =
        platform === 'tb' ? normalizeTbVideoFolder(state.pack.videoFolderName || '') : '';
      let nextFolder = prevFolder;
      let nextVideoFolder = prevVideoFolder;
      try {
        // 同步在其他标签页（图片/视频空间）刚重新锁定的店铺专属目录，并与映射原子更新，避免跨店或新目录混用旧映射
        const latestPackResp = await sendSwMessage({
          type: MSG.PACK_LATEST,
          core_id: coreId,
          platform,
          shop_id: activeShopId,
        });
        if (state.running || seq !== state.loadSeq || state.selectedCoreId !== coreId || !state.pack) return;
        if (latestPackResp?.ok !== false && hasCompiledPackResponse(latestPackResp)) {
          const latestFolder = extractEffectivePackFolder(
            latestPackResp,
            normalizeFolderPath,
            isMatchableFolder,
            extractActiveShopBinding,
            activeShopId,
          );
          if (latestFolder) {
            nextFolder = latestFolder;
          }
          if (platform === 'tb') {
            nextVideoFolder = extractEffectiveVideoFolder(
              latestPackResp,
              normalizeTbVideoFolder,
              isMatchableFolder,
              extractActiveShopBinding,
              activeShopId,
            );
          }
        }
        const mapResp = await sendSwMessage({
          type: MSG.MATERIAL_MAPPINGS_GET,
          platform,
          shop_id: activeShopId,
          core_id: coreId,
          ...(nextFolder ? { folder_name: nextFolder } : {}),
          ...(nextVideoFolder ? { video_folder_name: nextVideoFolder } : {}),
        });
        if (state.running || seq !== state.loadSeq || state.selectedCoreId !== coreId || !state.pack) return;
        const folderChanged = nextFolder !== prevFolder || nextVideoFolder !== prevVideoFolder;
        if (mapResp?.ok === false) {
          if (folderChanged) {
            state.pack.folderName = nextFolder;
            state.pack.videoFolderName = nextVideoFolder;
            state.mappings = [];
            state.mappingsBySha = new Map();
            state.mappingsError = String(mapResp.error || '加载新锁定目录素材映射失败');
            renderBar();
          }
          return;
        }
        const rawMappings = mapResp?.data ?? mapResp;
        const nextMappings = Array.isArray(rawMappings)
          ? rawMappings
          : (Array.isArray(rawMappings?.mappings)
            ? rawMappings.mappings
            : (Array.isArray(rawMappings?.items) ? rawMappings.items : []));
        state.pack.folderName = nextFolder;
        state.pack.videoFolderName = nextVideoFolder;
        state.mappings = nextMappings;
        state.mappingsBySha = indexMappingsBySha(nextMappings);
        state.mappingsError = '';
        if (folderChanged) {
          const dirSummary =
            platform === 'tb' && (nextVideoFolder || prevVideoFolder)
              ? `图片目录 ${nextFolder || '未设置'} / 视频目录 ${nextVideoFolder || '未锁定'}`
              : nextFolder;
          pushLog({
            tier: '只读',
            step: '同步核心目录',
            message: `检测到素材空间已更新锁定目录：${dirSummary}（已映射 ${nextMappings.length} 项）`,
            tone: 'ok',
          });
        }
        renderBar();
      } catch (err) {
        if (
          (nextFolder !== prevFolder || nextVideoFolder !== prevVideoFolder) &&
          !state.running &&
          seq === state.loadSeq &&
          state.pack
        ) {
          state.pack.folderName = nextFolder;
          state.pack.videoFolderName = nextVideoFolder;
          state.mappings = [];
          state.mappingsBySha = new Map();
          state.mappingsError = String(err?.message || err || '加载新锁定目录素材映射失败');
          renderBar();
        }
      }
    }

    renderBar();
    if (state.selectedCoreId) {
      await loadSelectedPack(state.selectedCoreId);
    }

    // SPA 页面在 document_idle 后异步渲染页头标题与状态徽章，延迟复检一次上下文（及时解除「状态待确认」或升级只读锁）
    const settleTimers = [
      setTimeout(() => refreshPageContext({ rerender: true }), 800),
      setTimeout(() => refreshPageContext({ rerender: true }), 2200),
    ];

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshPageContext({ rerender: true });
        if (!state.running) {
          void syncPublishShop({ reason: 'visibility', reloadShops: true }).then(() => refreshMappingsOnly());
        }
      }
    };
    const onRouteChange = () => {
      setTimeout(() => refreshPageContext({ rerender: true }), 300);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('popstate', onRouteChange);
    window.addEventListener('hashchange', onRouteChange);

    meterTimer = setInterval(() => {
      if (state.running) {
        renderBar();
      }
    }, 500);

    window.addEventListener('beforeunload', () => {
      if (meterTimer) clearInterval(meterTimer);
      for (const t of settleTimers) clearTimeout(t);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('popstate', onRouteChange);
      window.removeEventListener('hashchange', onRouteChange);
      sentinel.stop();
      shopSwitcher?.destroy?.();
    });
  }

  initPublishBar().catch((err) => {
    console.error('[publish_bar] 初始化失败:', err);
  });
})();
