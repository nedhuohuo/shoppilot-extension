/**
 * 阶段一：三平台图片 / 素材空间顶部上传条（Shadow DOM）
 *
 * 适配顺序：拼多多（PDD）→ 淘宝千牛（TB）→ 京东（JD）
 * 阶段二升级：全页只读差异扫描（含翻页）+ 手动勾选部分文件精准上传
 *
 * 安全约束：
 * - 严禁使用 innerHTML，仅使用 dom_primitives.js 的 el() / clearNode()
 * - 严禁在默认根目录直接上传，必须先命中商品专属文件夹门禁
 * - 建夹与文件上传通过 RiskGate 保持同店铺串行执行（已移除主动限流等待）
 * - 命中风控哨兵立即熔断并上报 SW，绝不自动刷新或重试
 */

(() => {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL || typeof document === 'undefined') {
    return;
  }

  const HOST_ID = 'sp-material-space-bar';
  if (document.getElementById(HOST_ID) || window.__PDD_EXT_MATERIAL_BAR_MOUNTED__) return;
  window.__PDD_EXT_MATERIAL_BAR_MOUNTED__ = true;

  function detectPlatformFromUrl(href) {
    const s = String(href || '');
    if (/mms\.pinduoduo\.com\/material/i.test(s)) return 'pdd';
    if (/sucai\.wangpu\.taobao\.com|qn\.taobao\.com\/home\.htm\/(?:material|sucai-video)/i.test(s)) return 'tb';
    if (/wares-jdm\.jd\.com\/material/i.test(s)) return 'jd';
    return '';
  }

  function detectMediaScopeFromUrl(href) {
    const s = String(href || '');
    if (/qn\.taobao\.com\/home\.htm\/sucai-video/i.test(s)) return 'video';
    if (/sucai\.wangpu\.taobao\.com|qn\.taobao\.com\/home\.htm\/material/i.test(s)) return 'image';
    return 'all';
  }

  // 按当前空间作用域隔离素材（视频空间仅视频、淘宝图片空间仅非视频），防止跨空间误判「远端已删」
  function selectScopedPackMaterials(pack, mediaScope, isVideoFn) {
    const all = pack?.allMaterials || [];
    if (mediaScope === 'video') return all.filter((item) => isVideoFn(item));
    if (mediaScope === 'image') return all.filter((item) => !isVideoFn(item));
    return all;
  }

  // 按当前空间作用域过滤历史映射，防止图片空间误删 sucai-video 视频映射或同名不同后缀冲突
  function filterMappingsForScope(mappingsBySha, pack, mediaScope, isVideoFn) {
    if ((mediaScope !== 'video' && mediaScope !== 'image') || !(mappingsBySha instanceof Map)) {
      return mappingsBySha;
    }
    const videoShas = new Set(
      (pack?.allMaterials || [])
        .filter((item) => isVideoFn(item))
        .map((item) => String(item?.sha256 || '').trim().toLowerCase())
        .filter(Boolean),
    );
    const wantVideo = mediaScope === 'video';
    const scoped = new Map();
    for (const [sha, m] of mappingsBySha.entries()) {
      const explicitScope = String(m?.mediaScope || m?.media_scope || '').trim().toLowerCase();
      const isVideoMapping =
        explicitScope === 'video'
          ? true
          : explicitScope === 'image'
            ? false
            : videoShas.has(sha) ||
              isVideoFn({ role: m?.role || '', filename: m?.remoteName || '' });
      if (isVideoMapping === wantVideo) scoped.set(sha, m);
    }
    return scoped;
  }

  function countUnmappedMaterials(items, mappingsBySha) {
    let missing = 0;
    for (const item of items) {
      const sha = String(item?.sha256 || '').trim().toLowerCase();
      if (sha && !mappingsBySha.has(sha)) missing += 1;
    }
    return missing;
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

  async function initMaterialBar() {
    const platform = detectPlatformFromUrl(location.href);
    if (!platform) {
      window.__PDD_EXT_MATERIAL_BAR_MOUNTED__ = false;
      return;
    }

    const [{ FEATURE_KEYS }, { ensureContentFeatureOrWait }] = await Promise.all([
      import(chrome.runtime.getURL('shared/protocol.js')),
      import(chrome.runtime.getURL('shared/feature_gate.js')),
    ]);
    const featureGate = await ensureContentFeatureOrWait({
      featureKey: FEATURE_KEYS.PLATFORM_PUBLISH,
      hostId: HOST_ID,
    });
    if (!detectPlatformFromUrl(location.href)) {
      featureGate?.destroy?.();
      window.__PDD_EXT_MATERIAL_BAR_MOUNTED__ = false;
      return;
    }

    const [
      { createShadowBar },
      { el },
      { MSG, PLATFORM_URLS },
      { RiskGate, RiskBreakerError },
      { startRiskSentinel },
      {
        isVideoAssetItem,
        normalizePack,
        normalizeFolderPath,
        normalizeTbVideoFolder,
        suggestTbVideoFolder,
        indexMappingsBySha,
        parseUrlParams,
      },
      {
        MATERIAL_DIFF_STATUS,
        stripFileExt,
        normalizeAssetNameKey,
        getMaterialItemKey,
        getDiffStatusMeta,
        computeMaterialDiff,
        buildDefaultSelectedKeys,
        buildAllSelectedKeys,
        groupDiffItemsByRole,
        collectShasToClearForUpload,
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
      import(chrome.runtime.getURL('content/publish/material_diff.js')),
      import(chrome.runtime.getURL('shared/publish_shop.js')),
      import(chrome.runtime.getURL(`content/publish/adapters/${platform}_adapter.js`)),
    ]);

    // 动态 import 期间若 SPA 已切离素材空间，释放 featureGate 并退出
    if (detectPlatformFromUrl(location.href) !== platform) {
      featureGate?.destroy?.();
      window.__PDD_EXT_MATERIAL_BAR_MOUNTED__ = false;
      return;
    }

    const adapter =
      platform === 'pdd'
        ? adapterMod.createPddAdapter()
        : platform === 'tb'
          ? adapterMod.createTbAdapter()
          : adapterMod.createJdAdapter();

    const mountedHref = location.href;
    let ctx = adapter.detectContext(document, mountedHref);
    const mediaScope = ctx.mediaScope === 'video' ? 'video' : (ctx.mediaScope === 'image' ? 'image' : 'all');
    const isVideoSpace = mediaScope === 'video';
    const isImageSpace = mediaScope === 'image';
    const spaceLabel = isVideoSpace ? '视频空间' : (isImageSpace ? '图片空间' : '素材空间');
    const platformInfo = PLATFORM_URLS[platform] || { label: platform.toUpperCase(), publish: '' };

    const urlParams = parseUrlParams(location.href);
    const preferredCoreId = urlParams.get('coreId') || urlParams.get('core_id') || '';

    const state = {
      products: [],
      selectedCoreId: preferredCoreId,
      publishShops: [],
      promoCandidates: [],
      activeShop: null,
      shopSource: 'none',
      detectedShopName: ctx.shopDetected ? String(ctx.shopName || '') : '',
      urlShopHint: extractUrlShopHint(mountedHref),
      manualShopSelected: false,
      shopSyncInFlight: false,
      pack: null,
      packMissing: false,
      canonicalFolder: '',
      videoFolder: '',
      targetFolder: '',
      lockedFolder: '',
      otherSpacePendingCount: 0,
      locking: false,
      ensuringFolder: false,
      resettingRisk: false,
      batchSize: 5,
      mappingsBySha: new Map(),
      folderCheck: {
        ok: false,
        isRoot: true,
        currentFolder: '',
        folderPath: '',
        expectedFolder: '',
        reason: '待选择资料包',
      },
      // 阶段二：全页差异扫描 & 手动勾选状态
      drawerTab: 'files', // 'files' | 'logs'
      scanning: false,
      scanStopRequested: false,
      scanProgress: { page: 0, found: 0 },
      scanResult: null,
      diffResult: computeMaterialDiff([], null, new Map(), { scanComplete: false }),
      selectedKeys: new Set(),
      // 上传执行状态
      uploading: false,
      stopRequested: false,
      riskBroken: false,
      riskReason: '',
      progress: { done: 0, total: 0, skipped: 0, failed: 0 },
      logFilter: 'all', // 'all' | 'alerts'
      logs: [],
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
      bar?.setTitle?.(
        shopName
          ? `${platformInfo.label} ${spaceLabel} · ${shopName}`
          : `${platformInfo.label} ${spaceLabel}`,
      );
    };

    const pushLog = (tier, message, tone = 'neutral') => {
      const ts = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      state.logs.unshift({ ts, tier, message, tone });
      if (state.logs.length > 80) state.logs.length = 80;
      bar?.setLiveTicker(`${tier} · ${message}`, tone);
      if ((tone === 'warn' || tone === 'danger') && bar && !bar.isDrawerOpen()) {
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
        state.scanStopRequested = true;
        state.uploading = false;
        state.scanning = false;
        state.riskBroken = true;
        state.riskReason = hit.reason || '检测到风控验证/异常响应，已立即熔断';
        gate.tripBreaker(riskKey, state.riskReason);
        pushLog('风控熔断', state.riskReason, 'danger');
        await sendSwMessage({
          type: MSG.RISK_TRIGGER_BREAK,
          shopKey: riskKey,
          platform,
          reason: state.riskReason,
          code: hit.code || 'RISK_HIT',
        });
        state.drawerTab = 'logs';
        renderBar();
        bar?.toggleDrawer(true, { force: true });
      },
    });

    bar = createShadowBar({
      id: HOST_ID,
      title: `${platformInfo.label} ${spaceLabel}`,
      badgeText: '初始化中...',
      badgeTone: 'neutral',
      drawerTitle: `${platformInfo.label} 文件清单与日志`,
      defaultDrawerSize: 'wide',
      onOpenSidePanel: () => sendSwMessage({ type: MSG.OPEN_SIDE_PANEL }),
      onDrawerChange: () => renderBar(),
    });

    // 注入紧凑按钮/下拉/文件清单样式（仅作用于 Shadow Root）
    bar.shadow.append(
      el(
        'style',
        null,
        `
        .sp-mat-row { display: inline-flex; align-items: center; gap: 5px; flex-wrap: nowrap; font-size: 12px; min-width: 0; }
        .sp-mat-wrap-row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; font-size: 12px; }
        .sp-mat-select { height: 28px; max-width: 175px; border: 1px solid var(--sp-border); border-radius: 6px; background: #fff; color: var(--sp-fg); padding: 0 7px; font-size: 12px; flex-shrink: 0; }
        .sp-mat-input { height: 28px; width: 150px; border: 1px solid var(--sp-border); border-radius: 6px; background: #fff; color: var(--sp-fg); padding: 0 7px; font-size: 12px; }
        .sp-mat-input:focus { outline: none; border-color: var(--sp-primary); box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.14); }
        .sp-mat-btn { height: 28px; border-radius: 6px; border: 1px solid var(--sp-border); background: #fff; color: var(--sp-fg); padding: 0 8px; font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; display: inline-flex; align-items: center; gap: 3px; }
        .sp-mat-btn:hover:not(:disabled) { background: var(--sp-surface); }
        .sp-mat-btn:disabled { opacity: 0.45; cursor: not-allowed; }
        .sp-mat-btn.primary { background: var(--sp-primary); border-color: var(--sp-primary); color: #fff; }
        .sp-mat-btn.primary:hover:not(:disabled) { background: var(--sp-primary-hover); }
        .sp-mat-btn.warn { background: var(--sp-warn-bg); border-color: var(--sp-warn-border); color: #b45309; }
        .sp-mat-btn.danger { background: var(--sp-danger); border-color: var(--sp-danger); color: #fff; }
        .sp-mat-btn.active { background: var(--sp-fg); border-color: var(--sp-fg); color: #fff; }
        .sp-mat-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 999px; font-size: 12px; font-family: var(--sp-mono); border: 1px solid var(--sp-border-soft); background: var(--sp-surface); color: var(--sp-fg-secondary); white-space: nowrap; max-width: 220px; overflow: hidden; text-overflow: ellipsis; }
        .sp-mat-pill.primary { background: #eff6ff; border-color: #bfdbfe; color: #1d4ed8; }
        .sp-mat-pill.ok { background: var(--sp-success-bg); border-color: var(--sp-success-border); color: #15803d; }
        .sp-mat-pill.warn { background: var(--sp-warn-bg); border-color: var(--sp-warn-border); color: #b45309; }
        .sp-mat-pill.danger { background: var(--sp-danger-bg); border-color: var(--sp-danger-border); color: var(--sp-danger); }
        .sp-mat-pill.dark { background: var(--sp-fg); border-color: var(--sp-fg); color: #fff; }
        .sp-mat-drawer { display: flex; flex-direction: column; gap: 8px; font-size: 12px; color: var(--sp-fg); }
        .sp-mat-drawer-tabs { display: flex; align-items: center; justify-content: space-between; gap: 6px; border-bottom: 1px solid var(--sp-border-soft); padding-bottom: 6px; }
        .sp-mat-tab-group { display: inline-flex; align-items: center; gap: 4px; }
        .sp-mat-tab-btn { height: 26px; border-radius: 7px; border: 1px solid var(--sp-border-soft); background: var(--sp-surface); color: var(--sp-fg-secondary); padding: 0 10px; font-size: 12px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
        .sp-mat-tab-btn.active { background: var(--sp-fg); border-color: var(--sp-fg); color: #fff; }
        .sp-mat-drawer-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
        .sp-mat-filter-btn { min-height: 24px; height: 24px; border-radius: 999px; border: 1px solid var(--sp-border-soft); background: var(--sp-surface); color: var(--sp-fg-secondary); padding: 0 8px; font-size: 12px; cursor: pointer; white-space: nowrap; }
        .sp-mat-filter-btn:hover:not(:disabled) { background: var(--sp-border-soft); color: var(--sp-fg); }
        .sp-mat-filter-btn:disabled { opacity: 0.45; cursor: not-allowed; }
        .sp-mat-filter-btn.active { background: var(--sp-fg); border-color: var(--sp-fg); color: #fff; }
        .sp-mat-filter-btn.danger { background: var(--sp-danger-bg); border-color: var(--sp-danger-border); color: var(--sp-danger); }
        .sp-mat-warn-banner { padding: 6px 8px; border-radius: 7px; background: var(--sp-warn-bg); border: 1px solid var(--sp-warn-border); color: #92400e; font-size: 12px; line-height: 1.45; }
        .sp-mat-file-list { max-height: 360px; overflow-y: auto; display: flex; flex-direction: column; gap: 7px; padding-right: 2px; }
        .sp-mat-group { border: 1px solid var(--sp-border-soft); border-radius: 8px; background: var(--sp-surface-warm); overflow: hidden; }
        .sp-mat-group-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 5px 8px; background: var(--sp-surface); border-bottom: 1px solid var(--sp-border-soft); font-weight: 600; font-size: 12px; }
        .sp-mat-group-label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; min-width: 0; }
        .sp-mat-group-count { font-family: var(--sp-mono); font-size: 12px; color: var(--sp-muted); flex-shrink: 0; }
        .sp-mat-group-items { display: flex; flex-direction: column; }
        .sp-mat-file-row { display: flex; align-items: center; gap: 6px; padding: 4px 8px; border-bottom: 1px solid rgba(0, 0, 0, 0.04); cursor: pointer; }
        .sp-mat-file-row:last-child { border-bottom: none; }
        .sp-mat-file-row:hover { background: rgba(0, 113, 227, 0.04); }
        .sp-mat-file-row input[type="checkbox"], .sp-mat-group-head input[type="checkbox"] { margin: 0; cursor: pointer; flex-shrink: 0; }
        .sp-mat-file-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--sp-mono); font-size: 12px; color: var(--sp-fg); }
        .sp-mat-status-tag { flex-shrink: 0; padding: 1px 6px; border-radius: 999px; font-size: 12px; font-weight: 600; border: 1px solid transparent; white-space: nowrap; }
        .sp-mat-status-tag.primary { background: #eff6ff; border-color: #bfdbfe; color: #1d4ed8; }
        .sp-mat-status-tag.danger { background: var(--sp-danger-bg); border-color: var(--sp-danger-border); color: var(--sp-danger); }
        .sp-mat-status-tag.warn { background: var(--sp-warn-bg); border-color: var(--sp-warn-border); color: #b45309; }
        .sp-mat-status-tag.ok { background: var(--sp-success-bg); border-color: var(--sp-success-border); color: #15803d; }
        .sp-mat-status-tag.neutral { background: var(--sp-surface); border-color: var(--sp-border-soft); color: var(--sp-muted); }
        .sp-mat-log-list { max-height: 360px; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
        .sp-mat-log-item { display: flex; flex-direction: column; gap: 2px; padding: 5px 8px; border-radius: 6px; background: var(--sp-surface-warm); border: 1px solid var(--sp-border-soft); line-height: 1.4; }
        .sp-mat-log-head { display: flex; align-items: center; gap: 6px; width: 100%; font-size: 12px; }
        .sp-mat-log-time { font-family: var(--sp-mono); opacity: 0.68; flex-shrink: 0; }
        .sp-mat-log-item.danger { background: var(--sp-danger-bg); border-color: var(--sp-danger-border); color: var(--sp-danger); }
        .sp-mat-log-item.warn { background: var(--sp-warn-bg); border-color: var(--sp-warn-border); color: #b45309; }
        .sp-mat-log-item.ok { background: var(--sp-success-bg); border-color: var(--sp-success-border); color: #15803d; }
        .sp-mat-log-msg { width: 100%; font-size: 12px; word-break: break-word; overflow-wrap: anywhere; }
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
        // 切换店铺必须立即清空原店铺的目录锁定、扫描缓存与映射，杜绝跨店串用
        state.lockedFolder = '';
        state.scanResult = null;
        state.canonicalFolder = '';
        state.videoFolder = '';
        state.targetFolder = '';
        state.otherSpacePendingCount = 0;
        state.mappingsBySha = new Map();
        recomputeDiff({ resetSelection: true });
      }
      if (warning) {
        pushLog('防跨店提醒', warning, 'warn');
      } else if (shopChanged && nextId && source === 'manual') {
        pushLog('切换店铺', `已切换至「${nextShop.shop_name}」，已重置原目录锁定并重载该店绑定与映射`, 'ok');
      }
      if (shopChanged && reloadPack && state.selectedCoreId) {
        await loadSelectedPack(state.selectedCoreId);
      } else {
        refreshFolderGate();
        renderBar();
      }
      shopSwitcher?.refreshPopover?.();
    }

    async function syncPublishShop({ reason = 'init', reloadShops = false } = {}) {
      if (state.shopSyncInFlight) return state.activeShop;
      state.shopSyncInFlight = true;
      try {
        try {
          ctx = adapter.detectContext(document, location.href);
          state.detectedShopName = ctx?.shopDetected ? String(ctx.shopName || '') : '';
        } catch {
          // 忽略 SPA 瞬时 DOM 探测异常
        }
        if (reloadShops || state.publishShops.length === 0) {
          await loadRegisteredPublishShops();
        }
        // 非初始化复检时，若页面未识别到真实店铺且当前已确认店铺，保持当前选择不回退覆盖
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
          pushLog('店铺登记', `已自动登记当前页面店铺「${res.shop.shop_name}」`, 'ok');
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
            pushLog('防跨店提醒', res.warning, 'warn');
          }
        } else if (reason === 'init') {
          state.activeShop = null;
          state.shopSource = 'none';
          updateBarTitle();
          if (res.warning) {
            pushLog('店铺校验', res.warning, 'warn');
          }
          renderBar();
        }
        return state.activeShop;
      } catch (err) {
        pushLog('店铺加载', `获取发布店铺列表失败：${String(err?.message || err)}`, 'warn');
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

    function getEffectiveTargetFolder() {
      if (isVideoSpace) {
        return normalizeTbVideoFolder(
          state.lockedFolder || state.targetFolder || state.videoFolder || '',
        );
      }
      return normalizeFolderPath(state.lockedFolder || state.targetFolder || state.pack?.folderName || '');
    }

    function getDetectedFolderPath(check = state.folderCheck) {
      if (!check || !check.ok || check.isRoot) return '';
      const raw = check.folderPath || check.currentFolder || '';
      return isVideoSpace ? normalizeTbVideoFolder(raw) : normalizeFolderPath(raw);
    }

    function isCurrentFolderLocked() {
      const detected = getDetectedFolderPath();
      return Boolean(detected && state.lockedFolder && detected === state.lockedFolder);
    }

    function isScanIncomplete(scan = state.scanResult) {
      return Boolean(scan && scan.ok && (scan.truncated || scan.paginationStalled || scan.stopped));
    }

    function recomputeDiff({ resetSelection = false } = {}) {
      const materials = selectScopedPackMaterials(state.pack, mediaScope, isVideoAssetItem);
      const scopedMappings = filterMappingsForScope(
        state.mappingsBySha,
        state.pack,
        mediaScope,
        isVideoAssetItem,
      );
      const scan = state.scanResult;
      const incomplete = isScanIncomplete(scan);
      state.diffResult = computeMaterialDiff(
        materials,
        scan?.ok ? scan.items : null,
        scopedMappings,
        {
          scanComplete: Boolean(scan?.ok && !scan.stopped),
          truncated: incomplete,
          stopped: Boolean(scan?.stopped),
          folderName: getEffectiveTargetFolder(),
        },
      );
      if (resetSelection) {
        state.selectedKeys = buildDefaultSelectedKeys(state.diffResult);
      } else {
        const validKeys = new Set(state.diffResult.items.map((e) => e.key));
        for (const k of Array.from(state.selectedKeys)) {
          if (!validKeys.has(k)) state.selectedKeys.delete(k);
        }
      }
      return state.diffResult;
    }

    function getSelectedEntries() {
      const items = state.diffResult?.items || [];
      return items.filter((e) => state.selectedKeys.has(e.key));
    }

    async function fetchFolderScopedMappings(coreId, folderName, scope = mediaScope) {
      const activeShopId = getActiveShopId();
      if (!activeShopId) return new Map();
      const scopeParam = scope === 'image' || scope === 'video' ? { media_scope: scope } : {};
      const mapResp = await sendSwMessage({
        type: MSG.MATERIAL_MAPPINGS_GET,
        platform,
        shop_id: activeShopId,
        core_id: coreId,
        ...scopeParam,
        ...(folderName ? { folder_name: folderName } : {}),
      });
      return indexMappingsBySha(mapResp?.data ?? mapResp);
    }

    async function refreshOtherSpacePendingCount({ refreshFolders = false } = {}) {
      if (!state.pack || (!isImageSpace && !isVideoSpace) || !hasConfirmedShop()) {
        state.otherSpacePendingCount = 0;
        return 0;
      }
      const activeShopId = getActiveShopId();
      if (refreshFolders) {
        try {
          const latestResp = await sendSwMessage({
            type: MSG.PACK_LATEST,
            core_id: state.pack.coreId,
            platform,
            shop_id: activeShopId,
          });
          const bindingInfo = extractActiveShopBinding(latestResp, activeShopId);
          if (bindingInfo.hasBindingContract) {
            if (isImageSpace && bindingInfo.hasExplicitVideoFolder) {
              state.videoFolder = normalizeTbVideoFolder(bindingInfo.videoFolderName);
            } else if (isVideoSpace && bindingInfo.folderName) {
              const latestImg = normalizeFolderPath(bindingInfo.folderName);
              if (latestImg) state.canonicalFolder = latestImg;
            }
          } else {
            const rawLatest = latestResp?.data ?? latestResp;
            const draftInner = rawLatest?.draft?.draft && typeof rawLatest.draft.draft === 'object'
              ? rawLatest.draft.draft
              : (rawLatest?.draft && typeof rawLatest.draft === 'object' ? rawLatest.draft : null);
            if (draftInner) {
              if (isImageSpace && Object.prototype.hasOwnProperty.call(draftInner, 'video_folder_name')) {
                state.videoFolder = normalizeTbVideoFolder(draftInner.video_folder_name);
              } else if (isVideoSpace && draftInner.folder_name) {
                const latestImg = normalizeFolderPath(draftInner.folder_name);
                if (latestImg) state.canonicalFolder = latestImg;
              }
            }
          }
        } catch {
          // 忽略瞬时拉取失败，回退当前缓存目录
        }
      }
      const otherScope = isImageSpace ? 'video' : 'image';
      const otherItems = selectScopedPackMaterials(state.pack, otherScope, isVideoAssetItem);
      if (otherItems.length === 0) {
        state.otherSpacePendingCount = 0;
        return 0;
      }
      const otherFolder =
        otherScope === 'video'
          ? (state.videoFolder || state.canonicalFolder || '')
          : (state.canonicalFolder || '');
      const otherMappings = await fetchFolderScopedMappings(
        state.pack.coreId,
        otherFolder,
        otherScope,
      );
      state.otherSpacePendingCount = countUnmappedMaterials(otherItems, otherMappings);
      return state.otherSpacePendingCount;
    }

    function refreshFolderGate() {
      const expectedFolder = getEffectiveTargetFolder();
      state.folderCheck = adapter.checkMaterialFolder(document, expectedFolder, {
        allowAnySubfolder: true,
      });
      const detected = getDetectedFolderPath(state.folderCheck);
      if (state.lockedFolder && (!detected || detected !== state.lockedFolder)) {
        state.lockedFolder = '';
        state.scanResult = null;
        recomputeDiff({ resetSelection: false });
      }
      renderBar();
      return state.folderCheck;
    }

    async function saveUploadedMapping(item, upRes, targetFolder) {
      const activeShopId = getActiveShopId();
      if (!activeShopId) {
        pushLog('请先选择店铺', '未确认当前发布店铺，已拦截素材映射写入', 'warn');
        return false;
      }
      const normalizedFolder = isVideoSpace
        ? normalizeTbVideoFolder(state.lockedFolder || targetFolder || upRes.folderName || '')
        : normalizeFolderPath(state.lockedFolder || targetFolder || upRes.folderName || '');
      const mappingScope = isVideoSpace ? 'video' : (isImageSpace ? 'image' : 'all');
      const saveResp = await sendSwMessage({
        type: MSG.MATERIAL_MAPPINGS_SAVE,
        platform,
        shop_id: activeShopId,
        core_id: state.pack.coreId,
        folder_name: normalizedFolder,
        media_scope: mappingScope,
        local_sha256: item.sha256,
        role: item.role,
        remote_id: upRes.remoteId,
        remote_name: upRes.remoteName,
        remote_url: upRes.remoteUrl,
      });
      if (saveResp?.ok === false) {
        pushLog('映射落库失败', `${item.filename}: ${saveResp.error || 'save_mapping_failed'}`, 'warn');
        return false;
      }

      const shaLower = String(item.sha256).toLowerCase();
      state.mappingsBySha.set(shaLower, {
        sha256: shaLower,
        role: item.role,
        folderName: normalizedFolder,
        mediaScope: mappingScope,
        remoteId: upRes.remoteId,
        remoteName: upRes.remoteName,
        remoteUrl: upRes.remoteUrl,
      });
      return true;
    }

    function recordUploadedRemoteItemInScan(item, upRes) {
      if (!state.scanResult?.ok) return;
      const filename = String(upRes?.remoteName || item?.filename || '').trim();
      if (!filename) return;
      const stem = stripFileExt(filename).toLowerCase();
      const normKey = normalizeAssetNameKey(filename);
      const remoteItem = {
        filename,
        stem,
        normKey,
        remoteId: String(upRes?.remoteId || ''),
        remoteUrl: String(upRes?.remoteUrl || ''),
        page: 1,
      };
      const items = Array.isArray(state.scanResult.items) ? state.scanResult.items : [];
      const existingIdx = items.findIndex(
        (r) =>
          (remoteItem.remoteId && r.remoteId === remoteItem.remoteId) ||
          (normKey && r.normKey === normKey) ||
          (stem && r.stem === stem),
      );
      if (existingIdx >= 0) {
        items[existingIdx] = remoteItem;
      } else {
        items.push(remoteItem);
      }
      state.scanResult.items = items;
      state.scanResult.empty = items.length === 0;
    }

    async function runFolderDiffScan(targetFolder, { autoTriggered = false } = {}) {
      if (state.riskBroken || state.uploading || state.scanning || !state.pack) return null;
      const check = refreshFolderGate();
      const folderForScan = normalizeFolderPath(targetFolder || getDetectedFolderPath(check) || getEffectiveTargetFolder());
      if (!folderForScan || !check.ok || check.isRoot) {
        pushLog('目录门禁', check.reason || '当前处于根目录或未识别到商品专属子目录，无法扫描差异', 'warn');
        return null;
      }

      if (typeof adapter.scanMaterialFolderAssets !== 'function') {
        recomputeDiff({ resetSelection: true });
        renderBar();
        return null;
      }

      state.scanning = true;
      state.scanStopRequested = false;
      state.scanProgress = { page: 0, found: 0 };
      renderBar();

      try {
        const scanRes = await adapter.scanMaterialFolderAssets(document, {
          expectedFolder: folderForScan,
          allowAnySubfolder: true,
          maxPages: 20,
          shouldStop: () => state.scanStopRequested || state.riskBroken,
          onPage: ({ page, totalItems }) => {
            state.scanProgress = { page, found: totalItems };
            renderBar();
          },
        });

        if (!scanRes?.ok) {
          state.scanResult = null;
          recomputeDiff({ resetSelection: false });
          pushLog('扫描差异', scanRes?.reason || '未能完成当前目录差异扫描', 'warn');
          return scanRes;
        }

        state.scanResult = scanRes;
        let diff = recomputeDiff({ resetSelection: false });

        // 自动补记「本地无映射但远端实扫命中同名且无冲突」的素材，避免重复上传
        let reconciledCount = 0;
        const reconcilableEntries = diff.items.filter((e) => e.reconcilable && e.remoteItem);
        for (const entry of reconcilableEntries) {
          const r = entry.remoteItem;
          const saved = await saveUploadedMapping(
            entry.item,
            {
              folderName: folderForScan,
              remoteId: r.remoteId || r.filename || `${platform}_local_${entry.sha256.slice(0, 12)}`,
              remoteName: r.filename || entry.filename,
              remoteUrl: r.remoteUrl || '',
            },
            folderForScan,
          );
          if (saved) reconciledCount += 1;
        }

        // 补记后重算差异并按规则默认勾选全部 missing_remote + deleted_remote
        diff = recomputeDiff({ resetSelection: true });

        if (scanRes.stopped) {
          pushLog(
            '扫描已停止',
            `已停在第 ${scanRes.pagesScanned} 页（发现 ${scanRes.items.length} 项），扫描不完整，已保守保留本地映射，可手动勾选上传`,
            'warn',
          );
        } else if (scanRes.truncated || scanRes.paginationStalled) {
          pushLog(
            '扫描不完整',
            `已扫描 ${scanRes.pagesScanned} 页（远端 ${scanRes.items.length} 项），扫描不完整，已保守保留本地映射，可手动勾选上传`,
            'warn',
          );
        } else {
          const s = diff.summary;
          const prefix = autoTriggered ? '目录差异扫描完成' : '重新扫描完成';
          pushLog(
            prefix,
            `全页扫描 ${scanRes.pagesScanned} 页（远端 ${scanRes.items.length} 项${reconciledCount > 0 ? `，自动补记 ${reconciledCount} 项` : ''}）：未上传 ${s.missingRemote} · 远端已删 ${s.deletedRemote} · 内容更新 ${s.changedLocal} · 已存在 ${s.synced}（已默认勾选 ${state.selectedKeys.size} 项）`,
            s.deletedRemote > 0 || s.changedLocal > 0 ? 'warn' : 'ok',
          );
        }
        return scanRes;
      } catch (err) {
        pushLog('扫描异常', String(err?.message || err), 'danger');
        return null;
      } finally {
        state.scanning = false;
        renderBar();
        renderDrawer();
      }
    }

    async function handleLockCurrentFolder() {
      if (state.riskBroken || state.uploading || state.locking || state.scanning || !state.pack) return;
      const activeShopId = getActiveShopId();
      if (!activeShopId) {
        pushLog('请先选择店铺', '未确认当前发布店铺，已拦截锁定目录，请先在顶条选择或新建店铺', 'warn');
        return;
      }
      const check = refreshFolderGate();
      const detected = getDetectedFolderPath(check);
      if (!detected || !check.ok || check.isRoot) {
        pushLog('目录门禁', check.reason || '当前处于默认根目录或未识别到子目录，请先进入商品专属目录后再锁定', 'warn');
        return;
      }

      const lockedValue = isVideoSpace ? normalizeTbVideoFolder(detected) : detected;
      if (!lockedValue) {
        pushLog('目录门禁', '当前目录为默认根目录或无效分组名，请先进入商品专属目录后再锁定', 'warn');
        return;
      }

      state.locking = true;
      renderBar();
      let lockSucceeded = false;
      try {
        // 多店铺隔离 + 双仓严格隔离：通过 PACK_SHOP_BINDING_SAVE 按 (core_id, platform, shop_id) 独立写入目录
        const bindingPatch = isVideoSpace
          ? { video_folder_name: lockedValue }
          : { folder_name: lockedValue };
        const patchResp = await sendSwMessage({
          type: MSG.PACK_SHOP_BINDING_SAVE,
          core_id: state.selectedCoreId,
          platform,
          shop_id: activeShopId,
          ...bindingPatch,
        });
        if (patchResp?.ok === false) {
          pushLog('目录同步失败', `无法同步目录「${lockedValue}」至店铺绑定：${patchResp.error || 'shop_binding_save_failed'}`, 'warn');
          return;
        }
        if (isVideoSpace) {
          state.videoFolder = lockedValue;
        } else {
          state.canonicalFolder = lockedValue;
        }
        state.targetFolder = lockedValue;
        state.lockedFolder = lockedValue;
        state.scanResult = null;
        state.mappingsBySha = await fetchFolderScopedMappings(state.selectedCoreId, lockedValue);
        if (isImageSpace && !state.videoFolder) {
          await refreshOtherSpacePendingCount();
        }
        recomputeDiff({ resetSelection: true });
        lockSucceeded = true;
      } catch (err) {
        pushLog('目录同步失败', String(err?.message || err), 'danger');
      } finally {
        state.locking = false;
        renderBar();
        renderDrawer();
      }

      if (lockSucceeded) {
        await runFolderDiffScan(lockedValue, { autoTriggered: true });
        const selectedCount = getSelectedEntries().length;
        const total = state.diffResult.summary.total;
        const folderKindLabel = isVideoSpace ? '视频目录' : '核心目录';
        pushLog(
          '目录已锁定',
          selectedCount === 0
            ? `已锁定「${getActiveShopName()}」${folderKindLabel}「${lockedValue}」（共 ${total} 项均已就绪；如需重传可点「选文件」手动勾选）`
            : `已锁定「${getActiveShopName()}」${folderKindLabel}「${lockedValue}」（已默认勾选 ${selectedCount}/${total} 项差异素材，可直接点击「上传已选 (${selectedCount})」）`,
          'ok',
        );
      }
    }

    async function handleApplyTargetFolder(rawName) {
      const activeShopId = getActiveShopId();
      if (!activeShopId) {
        pushLog('请先选择店铺', '未确认当前发布店铺，已拦截保存目录设置', 'warn');
        return;
      }
      const nextFolder = isVideoSpace
        ? normalizeTbVideoFolder(rawName ?? state.targetFolder ?? '')
        : normalizeFolderPath(rawName ?? state.targetFolder ?? '');
      state.targetFolder = nextFolder;
      state.lockedFolder = '';
      state.scanResult = null;
      if (state.selectedCoreId && nextFolder) {
        try {
          const patchResp = await sendSwMessage({
            type: MSG.PACK_SHOP_BINDING_SAVE,
            core_id: state.selectedCoreId,
            platform,
            shop_id: activeShopId,
            ...(isVideoSpace ? { video_folder_name: nextFolder } : { folder_name: nextFolder }),
          });
          if (patchResp?.ok === false) {
            pushLog('目标目录', `保存店铺目录绑定失败：${patchResp.error || 'shop_binding_save_failed'}`, 'warn');
            return;
          }
          if (isVideoSpace) {
            state.videoFolder = nextFolder;
          } else {
            state.canonicalFolder = nextFolder;
          }
          state.mappingsBySha = await fetchFolderScopedMappings(state.selectedCoreId, nextFolder);
          if (isImageSpace && !state.videoFolder) {
            await refreshOtherSpacePendingCount();
          }
          recomputeDiff({ resetSelection: true });
          pushLog(
            '目标目录',
            isVideoSpace
              ? `已保存「${getActiveShopName()}」视频空间目录：${nextFolder}${state.canonicalFolder ? `（图片目录保持：${state.canonicalFolder}）` : ''}`
              : `已保存「${getActiveShopName()}」目标文件夹设置：${nextFolder}`,
            'ok',
          );
        } catch (err) {
          pushLog('目标目录', `保存目标文件夹失败：${String(err?.message || err)}`, 'warn');
        }
      }
      const check = refreshFolderGate();
      if (check.ok) {
        pushLog('目录识别', `已识别当前目录「${getDetectedFolderPath(check)}」，请点击「锁定当前目录」确认并解锁上传`, 'ok');
      } else {
        pushLog('目录识别', check.reason || `尚未在页面识别到目录「${nextFolder}」，请进入该目录或点「进/建夹」`, 'warn');
      }
    }

    async function loadSelectedPack(coreId) {
      state.selectedCoreId = String(coreId || '');
      state.packMissing = false;
      state.lockedFolder = '';
      state.scanResult = null;
      state.scanProgress = { page: 0, found: 0 };
      if (!state.selectedCoreId) {
        state.pack = null;
        state.canonicalFolder = '';
        state.videoFolder = '';
        state.targetFolder = '';
        state.otherSpacePendingCount = 0;
        state.mappingsBySha = new Map();
        recomputeDiff({ resetSelection: true });
        refreshFolderGate();
        return;
      }

      const activeShopId = getActiveShopId();
      const packResp = await sendSwMessage({
        type: MSG.PACK_LATEST,
        core_id: state.selectedCoreId,
        platform,
        ...(activeShopId ? { shop_id: activeShopId } : {}),
      });

      const rawPackPayload = packResp?.data ?? packResp;
      const bindingInfo = extractActiveShopBinding(packResp, activeShopId);
      const savedDraftFolder = normalizeFolderPath(
        bindingInfo.hasBindingContract
          ? bindingInfo.folderName
          : (rawPackPayload?.draft?.draft?.folder_name ?? rawPackPayload?.draft?.folder_name ?? ''),
      );
      const savedDraftVideoFolder = normalizeTbVideoFolder(
        bindingInfo.hasBindingContract
          ? bindingInfo.videoFolderName
          : (rawPackPayload?.draft?.draft?.video_folder_name ?? rawPackPayload?.draft?.video_folder_name ?? ''),
      );
      const hasCompiledPack = Boolean(
        packResp?.ok !== false &&
          rawPackPayload &&
          (rawPackPayload.pack !== null && rawPackPayload.pack !== undefined
            ? typeof rawPackPayload.pack === 'object'
            : Boolean(rawPackPayload.pack_id || rawPackPayload.media || rawPackPayload.materials)),
      );

      const isAutoPlaceholderFolder = (name) => /^[A-Za-z0-9-]+_tb_\d+$/i.test(String(name || '').trim());
      const cleanDraftFolder = isAutoPlaceholderFolder(savedDraftFolder) ? '' : savedDraftFolder;
      state.canonicalFolder = cleanDraftFolder;
      state.videoFolder = savedDraftVideoFolder;
      state.otherSpacePendingCount = 0;

      if (!hasCompiledPack) {
        state.pack = null;
        state.packMissing = true;
        state.targetFolder = isVideoSpace
          ? (savedDraftVideoFolder || suggestTbVideoFolder(cleanDraftFolder))
          : cleanDraftFolder;
        const queryFolder = isVideoSpace
          ? (savedDraftVideoFolder || cleanDraftFolder)
          : cleanDraftFolder;
        state.mappingsBySha = await fetchFolderScopedMappings(state.selectedCoreId, queryFolder);
        recomputeDiff({ resetSelection: true });
        pushLog(
          '待整理',
          `该商品尚未整理 ${platformInfo.label} 资料包，请先在插件资料库中手动点击「整理 ${platformInfo.label} 资料包」`,
          'warn',
        );
      } else {
        state.pack = normalizePack(packResp);
        const cleanPackFolder = bindingInfo.hasBindingContract
          ? ''
          : (isAutoPlaceholderFolder(state.pack.folderName) ? '' : normalizeFolderPath(state.pack.folderName));
        const initialImageFolder = cleanDraftFolder || cleanPackFolder;
        const initialVideoFolder =
          savedDraftVideoFolder ||
          (bindingInfo.hasBindingContract ? '' : normalizeTbVideoFolder(state.pack.videoFolderName || ''));
        state.canonicalFolder = initialImageFolder;
        state.videoFolder = initialVideoFolder;

        if (isVideoSpace) {
          // 未锁定视频目录时保持 videoFolder 为空，仅在输入框预填图片目录非通用末级（≤30 字）作建议
          const lookupFolder = initialVideoFolder || initialImageFolder;
          state.mappingsBySha = await fetchFolderScopedMappings(state.selectedCoreId, lookupFolder);
          state.targetFolder =
            initialVideoFolder || suggestTbVideoFolder(initialImageFolder, state.pack.model || '');
        } else {
          let initialFolder = initialImageFolder;
          if (initialFolder) {
            state.mappingsBySha = await fetchFolderScopedMappings(state.selectedCoreId, initialFolder);
          } else {
            state.mappingsBySha = await fetchFolderScopedMappings(state.selectedCoreId, '');
            const mappedFolder = Array.from(state.mappingsBySha.values())
              .map((m) => normalizeFolderPath(m?.folderName || ''))
              .find((f) => f && !isAutoPlaceholderFolder(f));
            initialFolder = mappedFolder || '';
            if (initialFolder) state.canonicalFolder = initialFolder;
          }
          state.targetFolder = initialFolder;
        }
        await refreshOtherSpacePendingCount();
        recomputeDiff({ resetSelection: true });
        const scopedCount = selectScopedPackMaterials(state.pack, mediaScope, isVideoAssetItem).length;
        const countLabel = isVideoSpace
          ? `共 ${scopedCount} 项视频素材`
          : isImageSpace
            ? `共 ${scopedCount} 项图片素材`
            : `共 ${scopedCount} 项素材`;
        const dirDesc = isVideoSpace
          ? (state.videoFolder
              ? `视频目录：${state.videoFolder}`
              : `建议视频目录：${state.targetFolder || '待进入分组并锁定'}（未锁定）`)
          : `核心目录：${state.targetFolder || '待进入子目录并锁定'}`;
        pushLog(
          '加载',
          `已加载资料包 ${state.pack.coreId} v${state.pack.packVersion}（${countLabel}，${dirDesc}）`,
          'ok',
        );
      }

      refreshFolderGate();
      renderDrawer();
    }

    async function handleEnsureFolder() {
      if (state.riskBroken || !state.pack || state.ensuringFolder) return;
      if (!hasConfirmedShop()) {
        pushLog('请先选择店铺', '未确认当前发布店铺，请先在顶部条选择或新建店铺', 'warn');
        return;
      }
      const target = getEffectiveTargetFolder();
      if (!target) {
        pushLog('目标目录', '请先在输入框填写目标文件夹名称（严禁根目录）', 'warn');
        return;
      }
      state.ensuringFolder = true;
      renderBar();
      pushLog('目标目录', `正在进入/创建目标文件夹「${target}」...`, 'neutral');
      try {
        const res = await adapter.ensureMaterialFolder(document, target, gate, getRiskShopKey());
        refreshFolderGate();
        if (res.ok) {
          pushLog('目标目录', `目标文件夹就绪：${res.currentFolder || target}`, 'ok');
        } else {
          pushLog('目标目录', res.reason || '未能自动进入目标文件夹，请手动进入后点「锁定当前目录」', 'warn');
        }
      } catch (err) {
        if (err instanceof RiskBreakerError) {
          state.riskBroken = true;
          state.riskReason = err.reason;
          pushLog('风控熔断', err.message, 'danger');
        } else {
          pushLog('异常', String(err?.message || err), 'danger');
        }
      } finally {
        state.ensuringFolder = false;
        renderBar();
      }
    }

    function buildUploadBatches(items, maxImageBatchSize = 5) {
      const batchSize = Math.max(1, Number(maxImageBatchSize) || 1);
      const batches = [];
      let currentImages = [];
      const flushImages = () => {
        if (currentImages.length > 0) {
          batches.push(currentImages);
          currentImages = [];
        }
      };
      for (const item of items) {
        if (item.role === 'video' || item.isVideo) {
          flushImages();
          // 视频文件体积大（含主图视频与空间补充区视频），单独 1 个/批，避免阻塞图片批次
          batches.push([item]);
        } else {
          currentImages.push(item);
          if (currentImages.length >= batchSize) {
            flushImages();
          }
        }
      }
      flushImages();
      return batches;
    }

    async function handleStartUpload() {
      if (state.riskBroken || state.uploading || state.scanning || !state.pack) return;
      const activeShopId = getActiveShopId();
      const activeShopName = getActiveShopName();
      if (!activeShopId) {
        pushLog('请先选择店铺', '未确认当前发布店铺，已拦截素材上传，请先在顶部条选择或新建店铺', 'warn');
        return;
      }
      const riskKey = getRiskShopKey();
      const folderStatus = refreshFolderGate();
      if (!folderStatus.ok || folderStatus.isRoot) {
        pushLog('目录门禁', folderStatus.reason || '当前处于默认根目录，已拦截上传', 'warn');
        return;
      }
      if (!isCurrentFolderLocked()) {
        pushLog('目录未锁定', '请先点击「锁定当前目录」确认并同步目录至资料库后再开始上传', 'warn');
        return;
      }

      const diff = recomputeDiff({ resetSelection: false });
      const selectedEntries = diff.items.filter((e) => state.selectedKeys.has(e.key));
      if (selectedEntries.length === 0) {
        pushLog('未勾选文件', '当前未勾选文件，请在「选文件」清单中勾选需要上传或重传的素材', 'warn');
        return;
      }

      const targetFolderNow = getEffectiveTargetFolder();
      // 仅针对已勾选且存在旧映射的 sha256 精准调用 MATERIAL_MAPPINGS_CLEAR，绝不误清未勾选文件
      // 始终传入完整 state.pack.allMaterials，保护未勾选的图片 SHA 绝不被同名视频清理映射
      const shasToClear = collectShasToClearForUpload(
        selectedEntries,
        filterMappingsForScope(state.mappingsBySha, state.pack, mediaScope, isVideoAssetItem),
        state.pack.allMaterials,
      );
      if (shasToClear.length > 0) {
        const clearResp = await sendSwMessage({
          type: MSG.MATERIAL_MAPPINGS_CLEAR,
          platform,
          shop_id: activeShopId,
          core_id: state.pack.coreId,
          folder_name: targetFolderNow,
          ...(isImageSpace || isVideoSpace ? { media_scope: mediaScope } : {}),
          sha256_list: shasToClear,
        });
        if (clearResp?.ok === false) {
          pushLog('清理映射失败', `无法清理已选文件的旧映射，已中止上传：${clearResp.error || 'clear_mappings_failed'}`, 'warn');
          return;
        }
        for (const s of shasToClear) {
          state.mappingsBySha.delete(s);
        }
        pushLog(
          '清理旧映射',
          `已精准清理 ${shasToClear.length} 项已选文件的旧映射（其余未勾选文件映射完整保留）`,
          'warn',
        );
      }

      const itemsToUpload = selectedEntries.map((e) => e.item);
      const totalInPack = diff.summary.total;
      const unselectedCount = Math.max(0, totalInPack - itemsToUpload.length);
      const uploadedItems = [];

      state.uploading = true;
      state.stopRequested = false;
      state.progress = { done: 0, total: itemsToUpload.length, skipped: unselectedCount, failed: 0 };
      renderBar();

      try {
      const supportsBatch = typeof adapter.uploadMaterialBatch === 'function';
      const effectiveBatchSize = supportsBatch ? state.batchSize : 1;
      const queue = buildUploadBatches(itemsToUpload, effectiveBatchSize);
      const modeText =
        effectiveBatchSize > 1
          ? `分批批量上传（每批最多 ${effectiveBatchSize} 张，视频单独上传）`
          : '逐张串行上传';
      pushLog(
        '上传启动',
        `${modeText}：仅上传已勾选的 ${itemsToUpload.length} 项（拆分为 ${queue.length} 批，未勾选 ${unselectedCount} 项跳过），每批等进度条结束切回就绪态再发下一批`,
        'neutral',
      );

      let batchNo = 0;
      while (queue.length > 0) {
        if (state.stopRequested || state.riskBroken) {
          pushLog('已停止', '收到停止或风控熔断指令，立即终止剩余上传队列', 'warn');
          break;
        }

        // 每批上传前复核目录门禁，杜绝切换回根目录
        const curGate = refreshFolderGate();
        if (!curGate.ok || curGate.isRoot) {
          pushLog('目录门禁', `检测到目录离开商品专属文件夹，已中止上传：${curGate.reason}`, 'danger');
          break;
        }

        const batchItems = queue.shift();
        batchNo += 1;
        const targetFolder = getEffectiveTargetFolder();

        const fetchedSpecs = [];
        for (const item of batchItems) {
          const fileResp = await sendSwMessage({
            type: MSG.MATERIAL_FILE_FETCH,
            sha256: item.sha256,
            core_id: state.pack?.coreId || state.selectedCoreId || '',
          });
          const fileData = fileResp?.data ?? fileResp;
          if (!fileData?.base64) {
            state.progress.failed += 1;
            pushLog('拉取失败', `无法从本地服务读取素材 ${item.filename} (${fileResp?.error || 'no_base64'})`, 'danger');
            continue;
          }
          fetchedSpecs.push({
            item,
            spec: {
              ...item,
              base64: fileData.base64,
              contentType: fileData.contentType || fileData.content_type || item.contentType,
              filename: item.filename || fileData.filename,
              expectedFolder: targetFolder,
              allowAnySubfolder: true,
            },
          });
        }

        if (fetchedSpecs.length === 0) continue;

        const batchNames = fetchedSpecs.map((x) => x.spec.filename).join('、');
        pushLog(
          `批次 ${batchNo}`,
          `正在注入 ${fetchedSpecs.length} 项并等待进度条完成：${batchNames.slice(0, 90)}${batchNames.length > 90 ? '...' : ''}`,
          'neutral',
        );

        try {
          if (supportsBatch) {
            const batchRes = await adapter.uploadMaterialBatch(
              document,
              fetchedSpecs.map((x) => x.spec),
              gate,
              riskKey,
              {
                expectedFolder: targetFolder,
                allowAnySubfolder: true,
                shouldStop: () => state.stopRequested || state.riskBroken,
                onPhase: (phase) => {
                  if (phase === 'waiting_ready') {
                    pushLog(`批次 ${batchNo}`, '检测到上一轮进度条仍在运行，等待切回「选择图片/视频」...', 'neutral');
                  } else if (phase === 'uploading') {
                    pushLog(`批次 ${batchNo}`, '已进入上传进度条，等待本批全部上传完成...', 'neutral');
                  }
                },
              },
            );

            if (batchRes.stopped) {
              pushLog('已停止', batchRes.reason || '已手动停止上传', 'warn');
              break;
            }

            if (!batchRes.ok) {
              state.progress.failed += fetchedSpecs.length;
              pushLog(`批次 ${batchNo} 失败`, batchRes.reason || 'upload_batch_failed', 'warn');
              continue;
            }

            const processedCount = Number(batchRes.processedCount || batchRes.items?.length || 0);
            for (let idx = 0; idx < processedCount; idx += 1) {
              const pair = fetchedSpecs[idx];
              const upRes = batchRes.items[idx];
              if (!pair || !upRes) continue;
              const saved = await saveUploadedMapping(pair.item, upRes, targetFolder);
              if (saved) {
                recordUploadedRemoteItemInScan(pair.item, upRes);
                state.selectedKeys.delete(getMaterialItemKey(pair.item));
              }
              uploadedItems.push({
                role: pair.item.role,
                filename: pair.item.filename,
                sha256: pair.item.sha256,
                remote_id: upRes.remoteId || '',
                remote_name: upRes.remoteName || '',
              });
              state.progress.done += 1;
            }

            if (processedCount < fetchedSpecs.length) {
              const restItems = fetchedSpecs.slice(processedCount).map((x) => x.item);
              queue.unshift(...restItems.map((it) => [it]));
            }

            recomputeDiff({ resetSelection: false });
            pushLog(
              `批次 ${batchNo} 完成`,
              `本批 ${processedCount} 项已上传完毕，累计 ${state.progress.done}/${state.progress.total}`,
              'ok',
            );
            renderBar();
          } else {
            const pair = fetchedSpecs[0];
            const upRes = await adapter.uploadMaterialFile(document, pair.spec, gate, riskKey);
            if (!upRes.ok) {
              state.progress.failed += 1;
              pushLog('上传失败', `${pair.item.filename}: ${upRes.reason || 'upload_failed'}`, 'warn');
              continue;
            }
            const saved = await saveUploadedMapping(pair.item, upRes, targetFolder);
            if (saved) {
              recordUploadedRemoteItemInScan(pair.item, upRes);
              state.selectedKeys.delete(getMaterialItemKey(pair.item));
            }
            uploadedItems.push({
              role: pair.item.role,
              filename: pair.item.filename,
              sha256: pair.item.sha256,
              remote_id: upRes.remoteId || '',
              remote_name: upRes.remoteName || '',
            });
            state.progress.done += 1;
            recomputeDiff({ resetSelection: false });
            pushLog('上传成功', `[${pair.item.role}] ${pair.item.filename} → 远端 ID: ${upRes.remoteId}`, 'ok');
            renderBar();
          }
        } catch (err) {
          if (err instanceof RiskBreakerError) {
            state.riskBroken = true;
            state.riskReason = err.reason;
            pushLog('风控熔断', err.message, 'danger');
            break;
          }
          state.progress.failed += fetchedSpecs.length;
          pushLog('上传异常', `批次 ${batchNo}: ${String(err?.message || err)}`, 'danger');
        }
      }

      const diffAfter = recomputeDiff({ resetSelection: false });
      // 每次素材空间上传结束后按空间作用域独立落盘上传记录：图片/视频分仓判定 completed，不再互相拖入 partial
      if ((uploadedItems.length > 0 || state.progress.failed > 0) && state.pack?.coreId) {
        const remainingPending =
          Number(diffAfter?.summary?.missingRemote || 0) +
          Number(diffAfter?.summary?.deletedRemote || 0) +
          Number(diffAfter?.summary?.changedLocal || 0);
        await refreshOtherSpacePendingCount({ refreshFolders: true });
        let uploadStatus = 'completed';
        if (uploadedItems.length === 0) {
          uploadStatus = 'failed';
        } else if (
          state.progress.failed > 0 ||
          state.stopRequested ||
          state.riskBroken ||
          uploadedItems.length < itemsToUpload.length ||
          remainingPending > 0
        ) {
          uploadStatus = 'partial';
        }
        const extraParts = [];
        if (state.progress.failed > 0) extraParts.push(`失败 ${state.progress.failed} 项`);
        if (remainingPending > 0) {
          const scopeUnit = isVideoSpace ? '视频' : (isImageSpace ? '图片' : '');
          extraParts.push(`尚余 ${remainingPending} 项${scopeUnit}待传`);
        }
        const summaryText =
          `${spaceLabel}上传 ${uploadedItems.length}/${itemsToUpload.length} 项` +
          (extraParts.length > 0 ? `（${extraParts.join('，')}）` : '');
        const recordedFolder = isVideoSpace
          ? normalizeTbVideoFolder(state.lockedFolder || targetFolderNow || '')
          : normalizeFolderPath(state.lockedFolder || targetFolderNow || '');
        const recResp = await sendSwMessage({
          type: MSG.PACK_UPLOAD_RECORD,
          core_id: state.pack.coreId,
          platform,
          upload_type: 'material_upload',
          media_scope: mediaScope,
          shop_id: activeShopId,
          shop_name: activeShopName,
          folder_name: recordedFolder,
          ...(isVideoSpace && recordedFolder ? { video_folder_name: recordedFolder } : {}),
          pack_id: state.pack.packId || '',
          core_revision: state.pack.coreRevision || 0,
          pack_manifest_sha256: state.pack.manifestSha256 || '',
          uploaded_count: uploadedItems.length,
          total_count: itemsToUpload.length,
          failed_count: state.progress.failed,
          status: uploadStatus,
          page_url: location.href,
          summary: summaryText,
          items: uploadedItems,
        });
        if (recResp?.ok === false) {
          pushLog('上传记录', `本次上传记录归档失败：${recResp.error || 'record_upload_failed'}`, 'warn');
        } else {
          pushLog('上传记录', `已记录本次上传（${summaryText}）`, uploadStatus === 'failed' ? 'warn' : 'ok');
        }
      }
      } catch (err) {
        pushLog('上传异常', `上传流程中断：${err?.message || err}`, 'danger');
      } finally {
        state.uploading = false;
        renderBar();
        renderDrawer();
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
        pushLog('人工恢复', '已由人工确认解除风控熔断状态', 'ok');
      } finally {
        state.resettingRisk = false;
        renderBar();
      }
    }

    function openPublishPage() {
      const targetUrl = buildShopScopedUrl(platformInfo.publish, {
        coreId: state.selectedCoreId,
        platform,
        shopId: getActiveShopId(),
      });
      if (!targetUrl) return;
      sendSwMessage({ type: MSG.OPEN_URL_TAB, url: targetUrl });
    }

    function openOtherSpacePage() {
      const base = isImageSpace ? platformInfo.videoSpace : platformInfo.materialSpace;
      const targetUrl = buildShopScopedUrl(base, {
        coreId: state.selectedCoreId,
        platform,
        shopId: getActiveShopId(),
      });
      if (!targetUrl) return;
      sendSwMessage({ type: MSG.OPEN_URL_TAB, url: targetUrl });
    }

    function openDrawerTab(tabName, { toggleIfSame = false } = {}) {
      const isOpen = bar.isDrawerOpen();
      if (toggleIfSame && isOpen && state.drawerTab === tabName) {
        bar.toggleDrawer(false, { userInitiated: true });
        return;
      }
      state.drawerTab = tabName;
      bar.setDrawerSize(tabName === 'files' ? 'wide' : 'compact');
      if (!isOpen) {
        bar.toggleDrawer(true, { userInitiated: true });
      }
      renderBar();
    }

    function renderFilesTabContent() {
      if (!state.pack) {
        return el(
          'div',
          { className: 'sp-mat-log-item' },
          state.packMissing
            ? `该商品尚未整理 ${platformInfo.label} 资料包，请先前往资料库手动整理。`
            : '请先在顶部下拉框选择商品资料包。',
        );
      }

      const diff = state.diffResult;
      const s = diff.summary;
      const selectedCount = getSelectedEntries().length;
      const folderLocked = isCurrentFolderLocked();
      const busy = state.uploading || state.scanning || state.riskBroken;
      const incomplete = isScanIncomplete(state.scanResult);

      const children = [];

      if (incomplete) {
        children.push(
          el(
            'div',
            { className: 'sp-mat-warn-banner' },
            `扫描不完整（已扫描 ${state.scanResult?.pagesScanned || 0} 页），已保守保留本地映射，可手动勾选上传。`,
          ),
        );
      }

      // 状态汇总徽章
      const summaryRow = el(
        'div',
        { className: 'sp-mat-wrap-row' },
        el(
          'span',
          { className: `sp-mat-pill ${s.pendingDiffCount > 0 ? 'primary' : ''}` },
          `待传差异 ${s.pendingDiffCount}`,
        ),
        el(
          'span',
          { className: `sp-mat-pill ${s.deletedRemote > 0 ? 'danger' : ''}` },
          `远端已删 ${s.deletedRemote}`,
        ),
        s.changedLocal > 0
          ? el('span', { className: 'sp-mat-pill warn' }, `内容更新 ${s.changedLocal}`)
          : null,
        el('span', { className: 'sp-mat-pill ok' }, `已存在 ${s.synced}`),
        el('span', { className: 'sp-mat-pill dark' }, `已选 ${selectedCount}`),
      );
      children.push(summaryRow);

      // 快捷选择与重新扫描按钮
      const controlsRow = el(
        'div',
        { className: 'sp-mat-drawer-toolbar' },
        el(
          'div',
          { className: 'sp-mat-wrap-row' },
          el(
            'button',
            {
              type: 'button',
              className: 'sp-mat-filter-btn',
              disabled: busy,
              title: '仅勾选「未上传」与「远端已删」的差异项',
              onClick: () => {
                state.selectedKeys = buildDefaultSelectedKeys(state.diffResult);
                renderBar();
              },
            },
            '仅选差异项',
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'sp-mat-filter-btn',
              disabled: busy || s.total === 0,
              onClick: () => {
                state.selectedKeys = buildAllSelectedKeys(state.diffResult);
                renderBar();
              },
            },
            '全选',
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'sp-mat-filter-btn',
              disabled: busy || selectedCount === 0,
              onClick: () => {
                state.selectedKeys = new Set();
                renderBar();
              },
            },
            '清空',
          ),
        ),
        state.scanning
          ? el(
              'button',
              {
                type: 'button',
                className: 'sp-mat-filter-btn danger',
                onClick: () => {
                  state.scanStopRequested = true;
                  pushLog('停止扫描', '用户请求停止全页差异扫描', 'warn');
                },
              },
              `停止扫描 (第${state.scanProgress.page || 1}页)`,
            )
          : el(
              'button',
              {
                type: 'button',
                className: 'sp-mat-filter-btn',
                disabled: !folderLocked || state.uploading || state.riskBroken,
                title: folderLocked
                  ? '全页扫描当前已锁定目录的远端素材并刷新差异状态'
                  : '请先锁定当前专属目录后再扫描差异',
                onClick: () => void runFolderDiffScan(state.lockedFolder, { autoTriggered: false }),
              },
              '重新扫描差异',
            ),
      );
      children.push(controlsRow);

      // 按角色分组清单
      const groups = groupDiffItemsByRole(diff.items);
      if (groups.length === 0) {
        children.push(
          el(
            'div',
            { className: 'sp-mat-log-item' },
            isVideoSpace
              ? '当前资料包暂无视频素材。'
              : isImageSpace
                ? '当前资料包暂无图片素材。'
                : '当前资料包暂无素材文件。',
          ),
        );
      } else {
        const groupNodes = groups.map((group) => {
          const groupSelected = group.items.filter((e) => state.selectedKeys.has(e.key)).length;
          const allChecked = group.items.length > 0 && groupSelected === group.items.length;
          const someChecked = groupSelected > 0 && groupSelected < group.items.length;

          const groupCb = el('input', {
            type: 'checkbox',
            checked: allChecked,
            disabled: busy,
            onChange: (ev) => {
              const shouldCheck = Boolean(ev.target.checked);
              for (const entry of group.items) {
                if (shouldCheck) state.selectedKeys.add(entry.key);
                else state.selectedKeys.delete(entry.key);
              }
              renderBar();
            },
          });
          groupCb.indeterminate = someChecked;

          const head = el(
            'div',
            { className: 'sp-mat-group-head' },
            el('label', { className: 'sp-mat-group-label' }, groupCb, el('span', null, group.label)),
            el('span', { className: 'sp-mat-group-count' }, `${groupSelected}/${group.items.length}`),
          );

          const rows = group.items.map((entry) => {
            const isChecked = state.selectedKeys.has(entry.key);
            const statusMeta = getDiffStatusMeta(entry.status);
            const rowCb = el('input', {
              type: 'checkbox',
              checked: isChecked,
              disabled: busy,
              onChange: (ev) => {
                if (ev.target.checked) state.selectedKeys.add(entry.key);
                else state.selectedKeys.delete(entry.key);
                renderBar();
              },
            });
            const tagTitle =
              entry.status === MATERIAL_DIFF_STATUS.SYNCED && entry.uncertain
                ? '扫描不完整，已保守保留本地映射；如需重传可手动勾选'
                : statusMeta.hint;
            return el(
              'label',
              { className: 'sp-mat-file-row', title: `${entry.filename}\n${tagTitle}` },
              rowCb,
              el('span', { className: 'sp-mat-file-name', title: entry.filename }, entry.filename),
              el(
                'span',
                { className: `sp-mat-status-tag ${statusMeta.tone}`, title: tagTitle },
                statusMeta.label,
              ),
            );
          });

          return el('div', { className: 'sp-mat-group' }, head, el('div', { className: 'sp-mat-group-items' }, ...rows));
        });

        children.push(el('div', { className: 'sp-mat-file-list' }, ...groupNodes));
      }

      return el('div', { className: 'sp-mat-drawer' }, ...children);
    }

    function renderLogsTabContent() {
      const alertLogs = state.logs.filter((e) => e.tone === 'warn' || e.tone === 'danger');
      const visibleLogs = state.logFilter === 'alerts' ? alertLogs : state.logs;

      const toolbar = el(
        'div',
        { className: 'sp-mat-drawer-toolbar' },
        el(
          'div',
          { className: 'sp-mat-row' },
          el(
            'button',
            {
              type: 'button',
              className: `sp-mat-filter-btn ${state.logFilter === 'all' ? 'active' : ''}`,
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
              className: `sp-mat-filter-btn ${state.logFilter === 'alerts' ? 'active' : ''}`,
              onClick: () => {
                state.logFilter = 'alerts';
                renderDrawer();
              },
            },
            `异常 (${alertLogs.length})`,
          ),
        ),
      );

      const logList = el(
        'div',
        { className: 'sp-mat-log-list' },
        visibleLogs.length === 0
          ? el(
              'div',
              { className: 'sp-mat-log-item' },
              state.logFilter === 'alerts'
                ? '暂无异常或告警日志。'
                : '暂无上传日志。选择资料包并进入商品专属文件夹即可开始。',
            )
          : visibleLogs.map((entry) =>
              el(
                'div',
                { className: `sp-mat-log-item ${entry.tone}` },
                el(
                  'div',
                  { className: 'sp-mat-log-head' },
                  el('span', { className: 'sp-mat-log-time' }, entry.ts),
                  el('span', { className: 'sp-mat-pill', style: { flexShrink: '0' } }, entry.tier),
                ),
                el('div', { className: 'sp-mat-log-msg' }, entry.message),
              ),
            ),
      );

      return el('div', { className: 'sp-mat-drawer' }, toolbar, logList);
    }

    function renderDrawer() {
      const metrics = gate.getMetrics(getRiskShopKey());
      const selectedCount = getSelectedEntries().length;
      const total = state.diffResult?.summary?.total || 0;
      const alertCount = state.logs.filter((e) => e.tone === 'warn' || e.tone === 'danger').length;

      const tabHeader = el(
        'div',
        { className: 'sp-mat-drawer-tabs' },
        el(
          'div',
          { className: 'sp-mat-tab-group' },
          el(
            'button',
            {
              type: 'button',
              className: `sp-mat-tab-btn ${state.drawerTab === 'files' ? 'active' : ''}`,
              onClick: () => {
                state.drawerTab = 'files';
                bar.setDrawerSize('wide');
                renderBar();
              },
            },
            `文件清单 (${selectedCount}/${total})`,
          ),
          el(
            'button',
            {
              type: 'button',
              className: `sp-mat-tab-btn ${state.drawerTab === 'logs' ? 'active' : ''}`,
              onClick: () => {
                state.drawerTab = 'logs';
                bar.setDrawerSize('compact');
                renderBar();
              },
            },
            `上传日志 (${state.logs.length})`,
            alertCount > 0 ? el('span', { className: 'sb-alert-pill' }, String(alertCount)) : null,
          ),
        ),
        el(
          'span',
          {
            className: `sp-mat-pill ${metrics.broken ? 'danger' : 'ok'}`,
            title: metrics.broken ? metrics.breakReason : '被动风控哨兵实时监控中（根目录禁传）',
          },
          metrics.broken ? `熔断: ${metrics.breakReason}` : '哨兵监控中',
        ),
      );

      const bodyNode = state.drawerTab === 'files' ? renderFilesTabContent() : renderLogsTabContent();
      bar.setDrawerContent(el('div', { className: 'sp-mat-drawer' }, tabHeader, bodyNode));
    }

    function renderBar() {
      const metrics = gate.getMetrics(getRiskShopKey());
      const diff = state.diffResult || computeMaterialDiff([], null, state.mappingsBySha, { scanComplete: false });
      const s = diff.summary;
      const selectedCount = getSelectedEntries().length;
      const shopConfirmed = hasConfirmedShop();

      if (state.riskBroken || metrics.broken) {
        const riskStopHint = '已立即停止所有上传与扫描，严禁自动重试或刷新';
        bar.setBadge(`风控熔断：${state.riskReason || metrics.breakReason}`, 'danger');
        bar.setMidContent(
          el('span', { className: 'sp-mat-pill danger', title: riskStopHint }, riskStopHint),
        );
        bar.setActions(
          el('button', { className: 'sp-mat-btn danger', disabled: state.resettingRisk, onClick: handleManualRiskReset }, state.resettingRisk ? '解除中...' : '已完成验证，解除熔断'),
        );
        renderDrawer();
        return;
      }

      const detectedFolder = getDetectedFolderPath();
      const folderLocked = shopConfirmed && isCurrentFolderLocked();

      if (state.uploading) {
        bar.setBadge(`批量上传中 (${state.progress.done}/${state.progress.total})`, 'warn');
      } else if (state.scanning) {
        bar.setBadge(
          `扫描差异中 (第 ${state.scanProgress.page || 1} 页 · ${state.scanProgress.found} 项)`,
          'primary',
        );
      } else if (!shopConfirmed) {
        bar.setBadge('请先选择店铺', 'warn');
      } else if (state.packMissing) {
        bar.setBadge(`未整理 ${platformInfo.label} 资料包`, 'warn');
      } else if (!state.pack) {
        bar.setBadge(`${getActiveShopName()} · 待选资料包`, 'neutral');
      } else if (folderLocked) {
        bar.setBadge(`已锁定目录：${state.lockedFolder}`, 'success');
      } else if (state.folderCheck.ok && detectedFolder) {
        bar.setBadge(`待锁定目录：${detectedFolder}`, 'warn');
      } else {
        bar.setBadge(state.folderCheck.isRoot ? '当前在根目录，禁止直传' : '目录未匹配专属文件夹', 'warn');
      }

      const shopTrigger = shopSwitcher.renderTrigger({
        activeShop: state.activeShop,
        shopSource: state.shopSource,
        disabled: state.uploading || state.scanning,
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
          className: 'sp-mat-select',
          'aria-label': '选择商品资料包',
          title: selectedProdTitle,
          disabled: state.uploading || state.scanning,
          onChange: (ev) => loadSelectedPack(ev.target.value),
        },
        el('option', { value: '' }, state.products.length ? '选择已整理资料包...' : '暂无可用商品资料'),
        ...state.products.map((p) => {
          const cid = String(p.core_id ?? p.coreId ?? '');
          const fullTitle = `${p.model_code || p.model || cid} · ${String(p.title || cid)}`;
          const label = `${p.model_code || p.model || cid} · ${String(p.title || cid).slice(0, 18)}`;
          return el('option', { value: cid, title: fullTitle, selected: cid === state.selectedCoreId }, label);
        }),
      );

      const folderPillText = folderLocked
        ? `已锁定: ${state.lockedFolder}`
        : state.folderCheck.ok && detectedFolder
          ? `目录: ${detectedFolder}`
          : (state.folderCheck.isRoot ? '根目录禁传' : `当前: ${state.folderCheck.currentFolder || '未知'}`);

      const folderPill = el(
        'span',
        {
          className: `sp-mat-pill ${folderLocked ? 'ok' : 'warn'}`,
          title: state.lockedFolder || detectedFolder || folderPillText,
        },
        folderPillText,
      );

      const incomplete = isScanIncomplete(state.scanResult);
      const statsText = incomplete
        ? `扫描不完整 · 已选 ${selectedCount}/${s.total}`
        : s.deletedRemote > 0
          ? `未传 ${s.missingRemote} · 已删 ${s.deletedRemote} · 已存 ${s.synced}`
          : `差异 ${s.pendingDiffCount} · 已存 ${s.synced}`;
      const statsTone =
        incomplete || s.deletedRemote > 0 || s.changedLocal > 0
          ? 'warn'
          : (s.pendingDiffCount === 0 && s.total > 0 ? 'ok' : '');

      const statsPill = state.pack
        ? el(
            'span',
            {
              className: `sp-mat-pill ${statsTone}`,
              title: incomplete
                ? '扫描不完整，已保守保留本地映射，可手动勾选上传'
                : `未上传 ${s.missingRemote} · 远端已删 ${s.deletedRemote} · 内容更新 ${s.changedLocal} · 已存在 ${s.synced} · 已选 ${selectedCount}`,
            },
            statsText,
          )
        : null;

      bar.setMidContent(el('div', { className: 'sp-mat-row' }, shopTrigger, selectEl, folderPill, statsPill));

      const actionNodes = [];
      if (state.packMissing && state.selectedCoreId) {
        actionNodes.push(
          el(
            'button',
            {
              className: 'sp-mat-btn warn',
              onClick: () =>
                sendSwMessage({
                  type: MSG.OPEN_DASHBOARD,
                  hash: `#product/${encodeURIComponent(state.selectedCoreId)}/packs/${encodeURIComponent(platform)}`,
                }),
            },
            `去资料库整理 ${platformInfo.label} 资料包`,
          ),
        );
      }

      if (state.pack && !folderLocked && !state.uploading && !state.scanning) {
        const folderInput = el('input', {
          type: 'text',
          className: 'sp-mat-input',
          placeholder: isVideoSpace ? '视频分组名（单层，≤30字）' : '核心目录，如 示例品牌 > BCT0208',
          title: isVideoSpace
            ? '千牛视频空间单层分组名（≤30字），进入分组后点「锁定当前目录」同步至 video_folder_name'
            : '可手动输入或直接进入目录后点「锁定当前目录」同步至资料库',
          value: state.targetFolder,
          disabled: !shopConfirmed || state.uploading || state.scanning,
          onInput: (ev) => {
            state.targetFolder = ev.target.value;
          },
          onKeydown: (ev) => {
            if (ev.key === 'Enter') {
              ev.preventDefault();
              void handleApplyTargetFolder(ev.target.value);
            }
          },
        });
        actionNodes.push(folderInput);
        if (!state.folderCheck.ok) {
          actionNodes.push(
            el(
              'button',
              { className: 'sp-mat-btn warn', disabled: !shopConfirmed || state.uploading || state.ensuringFolder, onClick: handleEnsureFolder },
              state.ensuringFolder ? '处理中...' : '进/建夹',
            ),
          );
        }
      }

      if (state.uploading) {
        actionNodes.push(
          el(
            'button',
            {
              className: 'sp-mat-btn danger',
              onClick: () => {
                state.stopRequested = true;
                pushLog('手动急停', '用户点击停止上传', 'warn');
              },
            },
            '急停',
          ),
        );
      } else if (state.scanning) {
        actionNodes.push(
          el(
            'button',
            {
              className: 'sp-mat-btn danger',
              onClick: () => {
                state.scanStopRequested = true;
                pushLog('停止扫描', '用户点击停止全页差异扫描', 'warn');
              },
            },
            `停止扫描 (第${state.scanProgress.page || 1}页)`,
          ),
        );
      } else if (state.pack) {
        if (!folderLocked) {
          actionNodes.push(
            el(
              'button',
              {
                className: 'sp-mat-btn primary',
                disabled: !shopConfirmed || state.locking || !state.folderCheck.ok || state.folderCheck.isRoot || !detectedFolder,
                title: !shopConfirmed
                  ? '请先选择发布店铺后再锁定目录'
                  : detectedFolder
                    ? `锁定「${detectedFolder}」为该商品核心素材目录并自动全页扫描差异`
                    : '请先在页面中进入商品专属子目录（严禁默认根目录）',
                onClick: () => void handleLockCurrentFolder(),
              },
              state.locking ? '同步目录中...' : '锁定当前目录',
            ),
          );
        } else {
          if (!isVideoSpace && typeof adapter.uploadMaterialBatch === 'function') {
            actionNodes.push(
              el(
                'select',
                {
                  className: 'sp-mat-select',
                  'aria-label': '单批上传图片数量',
                  style: { maxWidth: '88px' },
                  title: '单批上传图片数量（视频自动单独 1 个/批）',
                  value: String(state.batchSize),
                  onChange: (ev) => {
                    state.batchSize = Math.max(1, Number(ev.target.value) || 5);
                    renderBar();
                  },
                },
                el('option', { value: '5', selected: state.batchSize === 5 }, '5张/批'),
                el('option', { value: '10', selected: state.batchSize === 10 }, '10张/批'),
                el('option', { value: '1', selected: state.batchSize === 1 }, '逐张(1)'),
              ),
            );
          }
          actionNodes.push(
            el(
              'button',
              {
                className: 'sp-mat-btn',
                disabled: !state.folderCheck.ok || state.folderCheck.isRoot,
                title: '全页扫描当前已锁定目录的远端素材并比对差异',
                onClick: () => void runFolderDiffScan(state.lockedFolder, { autoTriggered: false }),
              },
              '扫描差异',
            ),
          );
          const filesDrawerActive = bar.isDrawerOpen() && state.drawerTab === 'files';
          actionNodes.push(
            el(
              'button',
              {
                className: `sp-mat-btn ${filesDrawerActive ? 'active' : ''}`,
                'aria-expanded': filesDrawerActive ? 'true' : 'false',
                title: '展开文件清单查看差异状态并勾选要上传/重传的素材',
                onClick: () => openDrawerTab('files', { toggleIfSame: true }),
              },
              `选文件 (${selectedCount}/${s.total})`,
            ),
          );
          actionNodes.push(
            el(
              'button',
              {
                className: 'sp-mat-btn primary',
                disabled: !shopConfirmed || !state.folderCheck.ok || state.folderCheck.isRoot || selectedCount === 0,
                title: !shopConfirmed
                  ? '请先选择发布店铺后再开始上传'
                  : selectedCount === 0
                    ? '当前未勾选文件，可在「选文件」清单中勾选要传或重传的文件'
                    : `仅上传已勾选的 ${selectedCount} 项素材至当前已锁定目录`,
                onClick: () => void handleStartUpload(),
              },
              `上传已选 (${selectedCount})`,
            ),
          );
        }
      }

      if (state.pack && !folderLocked && !state.uploading && !state.scanning) {
        const filesDrawerActive = bar.isDrawerOpen() && state.drawerTab === 'files';
        actionNodes.push(
          el(
            'button',
            {
              className: `sp-mat-btn ${filesDrawerActive ? 'active' : ''}`,
              'aria-expanded': filesDrawerActive ? 'true' : 'false',
              title: '查看资料包素材清单并预先勾选',
              onClick: () => openDrawerTab('files', { toggleIfSame: true }),
            },
            `选文件 (${selectedCount}/${s.total})`,
          ),
        );
      }

      if (state.pack && state.otherSpacePendingCount > 0) {
        if (isImageSpace && platformInfo.videoSpace) {
          actionNodes.push(
            el(
              'button',
              {
                className: 'sp-mat-btn warn',
                title: `该商品还有 ${state.otherSpacePendingCount} 项视频待上传至千牛视频空间`,
                onClick: openOtherSpacePage,
              },
              `去视频空间传视频 (${state.otherSpacePendingCount})`,
            ),
          );
        } else if (isVideoSpace && platformInfo.materialSpace) {
          actionNodes.push(
            el(
              'button',
              {
                className: 'sp-mat-btn warn',
                title: `该商品还有 ${state.otherSpacePendingCount} 项图片待上传至千牛图片空间`,
                onClick: openOtherSpacePage,
              },
              `去图片空间传图片 (${state.otherSpacePendingCount})`,
            ),
          );
        }
      }

      if (state.pack && (s.pendingDiffCount === 0 || state.progress.done > 0)) {
        actionNodes.push(
          el('button', { className: 'sp-mat-btn', onClick: openPublishPage }, '前往发布页填充'),
        );
      }

      const unreadAlerts = bar.getAlertCount();
      const logsDrawerActive = bar.isDrawerOpen() && state.drawerTab === 'logs';
      actionNodes.push(
        el(
          'button',
          {
            className: `sp-mat-btn ${logsDrawerActive ? 'active' : ''}`,
            'aria-expanded': logsDrawerActive ? 'true' : 'false',
            onClick: () => openDrawerTab('logs', { toggleIfSame: true }),
          },
          '日志',
          unreadAlerts > 0 ? el('span', { className: 'sb-alert-pill' }, String(unreadAlerts)) : null,
        ),
      );

      bar.setActions(...actionNodes);
      renderDrawer();
    }

    // 先解析/确认当前发布店铺，再查询风控状态与商品列表，确保后续拉取严格按已确认 shop_id 隔离
    await syncPublishShop({ reason: 'init', reloadShops: true });

    // 同步 SW 中已有的风控状态
    const initialRiskKey = getRiskShopKey();
    const riskResp = await sendSwMessage({ type: MSG.RISK_GET_STATE, shopKey: initialRiskKey, platform });
    if (riskResp?.broken || riskResp?.data?.broken) {
      state.riskBroken = true;
      state.riskReason = riskResp.reason || riskResp.data?.reason || '该店铺处于全局风控熔断态';
      gate.tripBreaker(initialRiskKey, state.riskReason);
    }

    // 加载资料库商品列表
    const prodResp = await sendSwMessage({ type: MSG.PRODUCTS_LIST, platform });
    const rawList = Array.isArray(prodResp?.data)
      ? prodResp.data
      : (Array.isArray(prodResp)
        ? prodResp
        : (prodResp?.data?.items ?? prodResp?.data?.products ?? prodResp?.items ?? prodResp?.products ?? []));
    state.products = Array.isArray(rawList) ? rawList : [];

    renderBar();
    if (state.selectedCoreId) {
      await loadSelectedPack(state.selectedCoreId);
    } else {
      refreshFolderGate();
    }

    // SPA 顶栏店铺名常在 document_idle 后异步渲染，延迟复检并监听切回可见页签时防跨店核验
    const shopSettleTimers = [
      setTimeout(() => { void syncPublishShop({ reason: 'settle' }); }, 800),
      setTimeout(() => { void syncPublishShop({ reason: 'settle' }); }, 2200),
    ];
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !state.uploading && !state.scanning) {
        void syncPublishShop({ reason: 'visibility', reloadShops: true });
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const isEditingFolderInput = () => {
      const active = bar?.shadow?.activeElement;
      return Boolean(active && active.tagName === 'INPUT');
    };

    // 自动监听拼多多/千牛/京麦素材空间目录切换（扫描翻页和上传期间跳过，避免误解锁）
    let folderSyncTimer = null;
    const observeRoot = document.body || document.documentElement;
    const folderObserver =
      typeof MutationObserver !== 'undefined' && observeRoot
        ? new MutationObserver(() => {
            if (state.uploading || state.scanning || isEditingFolderInput()) return;
            if (folderSyncTimer) clearTimeout(folderSyncTimer);
            folderSyncTimer = setTimeout(() => {
              if (state.uploading || state.scanning || isEditingFolderInput()) return;
              const prevPath = getDetectedFolderPath(state.folderCheck);
              const prevFolder = state.folderCheck.currentFolder;
              const prevOk = state.folderCheck.ok;
              const nextCheck = adapter.checkMaterialFolder(document, getEffectiveTargetFolder(), {
                allowAnySubfolder: true,
              });
              const nextPath = getDetectedFolderPath(nextCheck);
              if (nextPath !== prevPath || nextCheck.currentFolder !== prevFolder || nextCheck.ok !== prevOk) {
                state.folderCheck = nextCheck;
                if (state.lockedFolder && nextPath !== state.lockedFolder) {
                  state.lockedFolder = '';
                  state.scanResult = null;
                  recomputeDiff({ resetSelection: false });
                  pushLog(
                    '目录切换',
                    `检测到页面切换到「${nextPath || nextCheck.currentFolder || '根目录'}」，已自动解除上传锁定，请重新点击「锁定当前目录」`,
                    'warn',
                  );
                }
                renderBar();
              }
            }, 300);
          })
        : null;
    if (observeRoot) {
      folderObserver?.observe(observeRoot, { childList: true, subtree: true, characterData: true });
    }

    const mountedScope = mediaScope;
    let lastHref = mountedHref;
    const handleBeforeUnload = () => cleanupBar({ destroyDom: false });
    const cleanupBar = ({ destroyDom = false } = {}) => {
      if (meterTimer) {
        clearInterval(meterTimer);
        meterTimer = null;
      }
      if (folderSyncTimer) {
        clearTimeout(folderSyncTimer);
        folderSyncTimer = null;
      }
      for (const t of shopSettleTimers) clearTimeout(t);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      folderObserver?.disconnect();
      sentinel.stop();
      featureGate?.destroy?.();
      shopSwitcher?.destroy?.();
      if (destroyDom) {
        bar?.destroy?.();
        window.__PDD_EXT_MATERIAL_BAR_MOUNTED__ = false;
      }
    };

    // 若初始化 await 期间已发生 SPA 路由切换，立刻按最新 URL 卸载/重建
    const checkRouteChange = () => {
      if (location.href === lastHref) return false;
      lastHref = location.href;
      const nextPlatform = detectPlatformFromUrl(lastHref);
      const nextScope = detectMediaScopeFromUrl(lastHref);
      if (nextPlatform !== platform || nextScope !== mountedScope) {
        state.stopRequested = true;
        state.scanStopRequested = true;
        cleanupBar({ destroyDom: true });
        if (nextPlatform) {
          window.__PDD_EXT_MATERIAL_BAR_MOUNTED__ = true;
          initMaterialBar().catch((err) => {
            window.__PDD_EXT_MATERIAL_BAR_MOUNTED__ = false;
            console.error('[material_bar] 路由切换重建失败:', err);
          });
        }
        return true;
      }
      return false;
    };
    if (checkRouteChange()) return;

    // 定时刷新上传进度 + 监听千牛 SPA 路由切换（离开素材空间立即卸载，图片/视频空间互切则按新作用域重建）
    meterTimer = setInterval(() => {
      if (checkRouteChange()) return;
      if (isEditingFolderInput()) return;
      if (state.uploading) {
        renderBar();
      }
    }, 500);

    window.addEventListener('beforeunload', handleBeforeUnload);
  }

  initMaterialBar().catch((err) => {
    window.__PDD_EXT_MATERIAL_BAR_MOUNTED__ = false;
    console.error('[material_bar] 初始化失败:', err);
  });
})();
