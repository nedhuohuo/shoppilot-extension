/**
 * 淘宝/天猫商品页非阻塞采集器
 *
 * 职责与安全红线：
 * 1. 先检查全局风控熔断 + 页面风控信号 + 淘宝登录 Cookie 名称（经 SW，不读值）；
 * 2. 命中风控/滑块/登录失效时立即停止并通知 SW 全局熔断，严禁自动重试或落残缺包；
 * 3. 详情图：经 SW 后台打开 pcADescUrl 详情 H5 页，被动捕获页面自身的 getdesc 响应（L2 限流，读完自动关闭）；
 * 4. 将原始事实交由本地服务后台流式下载并通过 SSE 接收实时进度；
 * 5. 采集完成后仅落核心资料库，严禁自动触发三平台打包或自动跳转页面。
 */

import { MSG } from '../../shared/protocol.js';
import { RiskGate } from '../../shared/risk_gate.js';
import {
  PROBE_READY_TYPE,
  PROBE_REQ_TYPE,
  PROBE_RES_TYPE,
} from './main_world_probe.js';

const ITEM_ID_RE = /^[0-9]{6,20}$/;

const URL_RISK_SIGNATURES = [
  [
    /login\.(?:taobao|tmall)\.com|\/member\/login|passport\.(?:taobao|tmall)\.com/i,
    '登录态失效，被跳转到登录页',
  ],
  [
    /sec\.(?:taobao|tmall)\.com|[?&]x5sec=|\/(?:punish|_____tmd_____)/i,
    '被跳转到风控处罚/拦截页',
  ],
];

const TITLE_RISK_SIGNATURES = [
  [/安全验证|验证码|滑动验证|访问受限|账号异常|操作频繁/, '页面标题出现风控提示'],
];

const BODY_RISK_HINTS = [
  '滑动验证',
  '拖动滑块',
  '请完成验证',
  '访问受限',
  '操作过于频繁',
  '为了您的账户安全',
  '账号存在异常',
];

const DESC_RISK_HINTS = [
  'RGV587_ERROR',
  'FAIL_SYS_USER_VALIDATE',
  'x5secdata',
  '_____tmd_____',
  '被挤爆啦',
];

export const COLLECT_STATES = Object.freeze({
  IDLE: 'IDLE',
  PRECHECK: 'PRECHECK',
  COLLECTING: 'COLLECTING',
  COMPLETE: 'COMPLETE',
  PARTIAL: 'PARTIAL',
  SKIPPED: 'SKIPPED',
  BLOCKED: 'BLOCKED',
  FAILED: 'FAILED',
});

export function extractTbItemId(urlString) {
  if (!urlString || typeof urlString !== 'string') return null;
  try {
    const u = new URL(urlString);
    const host = u.hostname.toLowerCase();
    const isDevHarness =
      (host === '127.0.0.1' || host === 'localhost') && u.pathname.startsWith('/__dev__/harness/tb-item');
    if (host !== 'detail.tmall.com' && host !== 'item.taobao.com' && !isDevHarness) {
      return null;
    }
    const id = String(u.searchParams.get('id') || '').trim();
    return ITEM_ID_RE.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function normalizeUrl(value) {
  if (typeof value !== 'string') return null;
  let url = value.trim();
  if (!url) return null;
  if (url.startsWith('//')) {
    url = `https:${url}`;
  } else if (url.startsWith('http://')) {
    url = `https://${url.slice('http://'.length)}`;
  }
  if (!url.startsWith('https://') || /[\r\n\t\s]/.test(url)) {
    return null;
  }
  return url;
}

/**
 * 去掉详情接口地址的 f 签名参数（与 platforms/tb/material/mapping.py 保持一致）。
 */
export function stripDescSignature(url) {
  if (typeof url !== 'string' || !url.trim()) {
    throw new Error('详情地址为空');
  }
  const normalized = normalizeUrl(url) || url.trim();
  const qIndex = normalized.indexOf('?');
  if (qIndex === -1) return normalized;
  const base = normalized.slice(0, qIndex);
  const query = normalized.slice(qIndex + 1);
  const kept = query
    .split('&')
    .filter((part) => part && !part.startsWith('f='));
  return kept.length > 0 ? `${base}?${kept.join('&')}` : base;
}

/**
 * 纯函数风控判定（完整对齐 platforms/tb/material/risk.py）。
 */
export function detectTbRiskReason(signals) {
  if (!signals || typeof signals !== 'object') return null;
  const url = String(signals.url || '');
  const title = String(signals.title || '');
  const hits = Array.isArray(signals.hit_selectors)
    ? signals.hit_selectors.map((x) => String(x)).filter(Boolean)
    : [];

  for (const [pattern, reason] of URL_RISK_SIGNATURES) {
    if (pattern.test(url)) return `${reason}（${url}）`;
  }
  for (const [pattern, reason] of TITLE_RISK_SIGNATURES) {
    if (pattern.test(title)) return `${reason}（${title}）`;
  }
  if (hits.length > 0) {
    return `页面出现滑块/验证码/风控弹窗（${hits.join(', ')}）`;
  }
  if (!signals.context_ready) {
    const body = String(signals.body_text || '');
    for (const hint of BODY_RISK_HINTS) {
      if (body.includes(hint)) {
        return `页面正文出现风控提示（${hint}）`;
      }
    }
  }
  return null;
}

export function detectDescRiskReason(payloadText, status = 200) {
  if (status === 429 || status === 403) {
    return `详情接口返回 HTTP ${status} 限流/风控状态`;
  }
  const text = String(payloadText || '');
  for (const hint of DESC_RISK_HINTS) {
    if (text.includes(hint)) {
      return `详情接口返回风控校验特征（${hint}）`;
    }
  }
  return null;
}

export function extractDescUrlFromContext(contextJsonOrObj) {
  if (!contextJsonOrObj) return null;
  let obj = contextJsonOrObj;
  if (typeof contextJsonOrObj === 'string') {
    try {
      obj = JSON.parse(contextJsonOrObj);
    } catch {
      return null;
    }
  }
  const raw = obj?.loaderData?.home?.data?.res?.item?.pcADescUrl;
  return normalizeUrl(raw);
}

export function summarizeContextFacts(contextJsonOrObj) {
  if (!contextJsonOrObj) return null;
  let obj = contextJsonOrObj;
  if (typeof contextJsonOrObj === 'string') {
    try {
      obj = JSON.parse(contextJsonOrObj);
    } catch {
      return null;
    }
  }
  const res = obj?.loaderData?.home?.data?.res;
  if (!res || typeof res !== 'object') return null;
  const item = res.item || {};
  const seller = res.seller || {};
  const skus = Array.isArray(res.skuBase?.skus) ? res.skuBase.skus : [];
  const headImages = Array.isArray(res.componentsVO?.headImageVO?.images)
    ? res.componentsVO.headImageVO.images
    : [];
  const mainImages = headImages.length > 0
    ? headImages
    : (Array.isArray(item.images) ? item.images : []);
  return {
    itemId: String(item.itemId || ''),
    title: String(item.title || ''),
    shopName: String(seller.sellerNick || seller.shopName || ''),
    mainImageCount: mainImages.length,
    skuCount: skus.length,
    descUrl: normalizeUrl(item.pcADescUrl),
  };
}

/**
 * 判断被动捕获的 getdesc 响应是否已包含非空详情 layout（可直接复用，免开后台详情页）。
 */
export function hasUsableDescLayout(payloadText) {
  if (typeof payloadText !== 'string' || !payloadText.trim()) return false;
  let text = payloadText.trim();
  if (!text.startsWith('{')) {
    const start = text.indexOf('(');
    if (start === -1) return false;
    text = text.slice(start + 1).replace(/\)\s*;?\s*$/, '').trim();
  }
  try {
    const doc = JSON.parse(text);
    const layout = doc?.data?.components?.layout;
    return Array.isArray(layout) && layout.length > 0;
  } catch {
    return false;
  }
}

function generateNonce() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `nonce_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

let probeInjectPromise = null;

function ensureMainWorldProbeLoaded(timeoutMs = 3000) {
  if (probeInjectPromise) return probeInjectPromise;
  probeInjectPromise = new Promise((resolve) => {
    const scriptUrl = chrome.runtime.getURL('content/collect/main_world_probe.js');
    const origin = window.location.origin;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onReady);
      clearTimeout(timer);
      resolve();
    };

    const onReady = (event) => {
      if (event.source !== window) return;
      if (origin && origin !== 'null' && event.origin !== origin) return;
      if (event.data?.type === PROBE_READY_TYPE) {
        finish();
      }
    };

    window.addEventListener('message', onReady);
    const timer = setTimeout(finish, timeoutMs);

    const script = document.createElement('script');
    script.type = 'module';
    script.src = scriptUrl;
    script.addEventListener('error', finish);
    (document.head || document.documentElement).appendChild(script);
  });
  return probeInjectPromise;
}

export async function probeTaobaoMainWorld({ timeoutMs = 4500 } = {}) {
  await ensureMainWorldProbeLoaded(Math.min(2500, timeoutMs));
  const nonce = generateNonce();
  const origin = window.location.origin;

  return new Promise((resolve, reject) => {
    let done = false;
    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      clearTimeout(timer);
    };

    const onMessage = (event) => {
      if (event.source !== window) return;
      if (origin && origin !== 'null' && event.origin !== origin) return;
      const msg = event.data;
      if (!msg || msg.type !== PROBE_RES_TYPE || msg.nonce !== nonce) return;
      done = true;
      cleanup();
      resolve(msg.snapshot);
    };

    const timer = setTimeout(() => {
      if (done) return;
      cleanup();
      reject(new Error('页面上下文读取超时，请确认商品页已完全加载'));
    }, timeoutMs);

    window.addEventListener('message', onMessage);
    window.postMessage(
      { type: PROBE_REQ_TYPE, nonce },
      origin && origin !== 'null' ? origin : '*',
    );
  });
}

/**
 * 解释详情捕获结果：命中风控特征立即上报；成功则返回 JSON 文本。
 * 详情数据来源：SW 后台打开 pcADescUrl 详情 H5 页，由 desc_capture_main.js 被动捕获页面自身的 getdesc 响应。
 * （pcADescUrl 本身是 HTML 页面，直接 fetch 拿不到详情数据，且手工构造 mtop 请求会因签名配置不一致失败。）
 */
export function interpretDescCapture(result) {
  if (!result || typeof result !== 'object') {
    return { ok: false, payload: null, riskReason: null, error: '详情捕获无返回' };
  }
  if (result.riskReason) {
    return { ok: false, payload: null, riskReason: String(result.riskReason) };
  }
  const payload = typeof result.payload === 'string' ? result.payload : '';
  const riskReason = payload ? detectDescRiskReason(payload) : null;
  if (riskReason) {
    return { ok: false, payload: null, riskReason };
  }
  if (result.ok && payload) {
    return { ok: true, payload, riskReason: null };
  }
  return { ok: false, payload: null, riskReason: null, error: String(result.error || '未捕获到详情数据') };
}

const defaultDescGate = new RiskGate({ defaultShopKey: 'tb:collect' });

export const DEFAULT_COLLECT_SCOPE = Object.freeze({
  main: true,
  sku: true,
  detail: true,
  video: true,
});

export const ASSET_MERGE_MODES = Object.freeze({
  APPEND: 'append',
  REPLACE: 'replace',
});

/**
 * 筛选尚未绑定其他 TB 商品、允许被本次采集绑定的手工产品文件夹。
 */
export function filterBindableManualFolders(products) {
  if (!Array.isArray(products)) return [];
  return products.filter((item) => {
    if (!item || typeof item !== 'object') return false;
    const coreId = String(item.core_id || item.id || '').trim();
    if (!coreId) return false;
    return String(item.source_platform || '').trim().toLowerCase() === 'manual';
  });
}

function escapeRegExp(text) {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitModelTokens(raw) {
  const text = String(raw || '').trim();
  if (!text) return [];
  return text
    .split(/[/\\,，、;\s|]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && /[A-Za-z0-9]/.test(t));
}

function normalizeCompactText(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[\s\-_·/\\()（）【】[\].,，。、]+/g, '');
}

/**
 * 仅从当前页面只读 DOM 读取商品标题与型号提示文本（零网络请求、零风控风险）。
 */
export function readTaobaoPageHintText(doc = globalThis.document) {
  if (!doc) return { title: '', text: '' };
  const rawDocTitle = String(doc.title || '')
    .replace(/[-_—|\s]*(tmall\.com天猫|天猫Tmall\.com|淘宝网|淘宝).*$/i, '')
    .trim();
  let heading = '';
  try {
    const h1 = doc.querySelector?.('h1, [class*="MainTitle"], [class*="ItemTitle"]');
    heading = String(h1?.textContent || '').replace(/\s+/g, ' ').trim();
  } catch {
    heading = '';
  }
  const title = heading || rawDocTitle;
  const text = [heading, rawDocTitle].filter(Boolean).join(' ');
  return { title, text };
}

/**
 * 根据淘宝页面标题/型号文本，在尚未绑定的手工产品文件夹中自动匹配最可能的同型号档案。
 * 优先级：1) 具体型号/系列型号边界精确命中；2) 长标题包含匹配。
 */
export function matchRecommendedManualFolder(manualFolders, pageHints = {}) {
  const list = filterBindableManualFolders(manualFolders);
  if (list.length === 0) return null;

  const rawTitle = String(pageHints?.title || '').trim();
  const rawModel = String(pageHints?.model || '').trim();
  const rawText = [rawModel, rawTitle, String(pageHints?.text || '').trim()].filter(Boolean).join(' ');
  if (!rawText) return null;

  const compactHaystack = normalizeCompactText(rawText);
  let best = null;

  for (const folder of list) {
    const coreId = String(folder.core_id || folder.id || '').trim();
    const folderTitle = String(folder.title || '').trim();
    const specificModel = String(folder.specific_model || '').trim();
    const modelCode = String(folder.model_code || '').trim();

    // 1) 型号精确匹配（优先具体型号，其次系列型号）
    const tokens = [
      ...splitModelTokens(specificModel),
      ...splitModelTokens(modelCode),
    ];
    let matchedToken = '';
    for (const tok of tokens) {
      const rx = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(tok)}(?![A-Za-z0-9])`, 'i');
      const compactTok = normalizeCompactText(tok);
      const compactHit = compactTok.length >= 4 && compactHaystack.includes(compactTok);
      if (rx.test(rawText) || compactHit) {
        if (tok.length > matchedToken.length) {
          matchedToken = tok;
        }
      }
    }

    let score = 0;
    let matchReason = '';
    if (matchedToken) {
      score = 100 + matchedToken.length;
      matchReason = `型号匹配 ${matchedToken}`;
    } else {
      // 2) 长标题包含匹配（至少 6 个有效字符）
      const compactFolderTitle = normalizeCompactText(folderTitle);
      const compactPageTitle = normalizeCompactText(rawTitle || rawText);
      if (
        compactFolderTitle.length >= 6 &&
        compactPageTitle.length >= 6 &&
        (compactPageTitle.includes(compactFolderTitle) || compactFolderTitle.includes(compactPageTitle))
      ) {
        score = 50 + Math.min(compactFolderTitle.length, compactPageTitle.length);
        matchReason = '标题匹配';
      }
    }

    if (score > 0 && (!best || score > best.score)) {
      best = {
        folder,
        coreId,
        title: folderTitle || coreId,
        specificModel: specificModel || modelCode,
        matchedToken,
        matchReason,
        score,
      };
    }
  }

  return best;
}

export function normalizeCollectScope(raw = {}, fallback = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const fb = fallback && typeof fallback === 'object' ? fallback : {};
  const pick = (key, altKey) => {
    if (src[key] !== undefined) return Boolean(src[key]);
    if (altKey && fb[altKey] !== undefined) return Boolean(fb[altKey]);
    if (fb[key] !== undefined) return Boolean(fb[key]);
    return DEFAULT_COLLECT_SCOPE[key];
  };
  return {
    main: pick('main', 'includeMain'),
    sku: pick('sku', 'includeSku'),
    detail: pick('detail', 'includeDetail'),
    video: pick('video', 'includeVideos'),
  };
}

export function hasAnyCollectScope(scope) {
  const s = normalizeCollectScope(scope);
  return Boolean(s.main || s.sku || s.detail || s.video);
}

export function createTbCollector({
  sendMessage,
  onStateChange,
  probeFn = null,
  fetchDescFn = null,
  descGate = defaultDescGate,
  getPageUrl = () => globalThis.location?.href || '',
  getPageHintText = () => readTaobaoPageHintText(),
} = {}) {
  let state = {
    status: COLLECT_STATES.IDLE,
    checking: false,
    itemId: null,
    dedupe: null,
    jobId: null,
    coreId: null,
    packId: null,
    stage: '',
    percent: 0,
    counts: { main: 0, main_3x4: 0, sku: 0, detail: 0, video: 0 },
    totals: { main: 0, main_3x4: 0, sku: 0, detail: 0, video: 0 },
    missing: [],
    failed: [],
    reason: '',
    includeVideos: true,
    collectScope: { ...DEFAULT_COLLECT_SCOPE },
    manualFolders: [],
    selectedTargetCoreId: '',
    recommendedManualMatch: null,
    userTouchedTarget: false,
    assetMergeMode: ASSET_MERGE_MODES.APPEND,
  };

  function emit(patch) {
    state = { ...state, ...patch };
    onStateChange?.(state);
    return state;
  }

  async function callSw(type, payload = {}) {
    const resp = await sendMessage({ type, payload });
    if (!resp || resp.ok === false) {
      throw new Error(resp?.error || `后台请求失败 (${type})`);
    }
    return resp.data;
  }

  async function runMainWorldProbe() {
    if (typeof probeFn === 'function') {
      return probeFn();
    }
    try {
      return await callSw(MSG.PROBE_TB_MAIN_WORLD);
    } catch {
      return probeTaobaoMainWorld();
    }
  }

  async function captureDesc(descUrl) {
    if (typeof fetchDescFn === 'function') {
      return fetchDescFn(descUrl);
    }
    const cleanUrl = stripDescSignature(descUrl);
    // L2：打开详情页会触发平台 getdesc 请求，走抖动 + 双滑动窗口 + 单通道串行
    return descGate.runApiTrigger('tb:collect', async () => {
      const data = await callSw(MSG.COLLECT_TB_DESC_CAPTURE, { desc_url: cleanUrl });
      return interpretDescCapture(data);
    });
  }

  function setTargetCoreId(coreId) {
    const clean = String(coreId || '').trim();
    const prev = state.selectedTargetCoreId;
    const nextMode = clean && !prev ? ASSET_MERGE_MODES.APPEND : state.assetMergeMode;
    return emit({
      selectedTargetCoreId: clean,
      userTouchedTarget: true,
      assetMergeMode: nextMode,
    });
  }

  function setAssetMergeMode(mode) {
    const normalized =
      String(mode || '').trim().toLowerCase() === ASSET_MERGE_MODES.REPLACE
        ? ASSET_MERGE_MODES.REPLACE
        : ASSET_MERGE_MODES.APPEND;
    return emit({ assetMergeMode: normalized });
  }

  async function loadManualFolders() {
    try {
      const raw = await callSw(MSG.PRODUCTS_LIST, {});
      const list = Array.isArray(raw) ? raw : raw?.items || raw?.products || [];
      return filterBindableManualFolders(list);
    } catch {
      return [];
    }
  }

  async function checkDedupe(itemId) {
    const targetId = itemId || state.itemId || extractTbItemId(getPageUrl());
    if (!targetId) return state;
    emit({ itemId: targetId, checking: true });
    try {
      const data = await callSw(MSG.COLLECT_CHECK, { platform: 'tb', item_id: targetId });
      const alreadyBound = Boolean(data?.exists || data?.collected);
      let manualFolders = [];
      let selectedTargetCoreId = '';
      let recommendedManualMatch = null;
      let nextMergeMode = state.assetMergeMode;
      if (!alreadyBound) {
        manualFolders = await loadManualFolders();
        const hints = typeof getPageHintText === 'function' ? getPageHintText() : {};
        recommendedManualMatch = matchRecommendedManualFolder(manualFolders, hints);
        if (
          state.selectedTargetCoreId &&
          manualFolders.some((f) => String(f.core_id || f.id || '') === state.selectedTargetCoreId)
        ) {
          selectedTargetCoreId = state.selectedTargetCoreId;
        } else if (!state.userTouchedTarget && recommendedManualMatch?.coreId) {
          selectedTargetCoreId = recommendedManualMatch.coreId;
          nextMergeMode = ASSET_MERGE_MODES.APPEND;
        }
      }
      const patch = {
        checking: false,
        dedupe: data,
        coreId: data?.core_id || data?.coreId || null,
        manualFolders,
        selectedTargetCoreId,
        recommendedManualMatch,
        assetMergeMode: nextMergeMode,
      };
      if (state.status === COLLECT_STATES.FAILED) {
        patch.status = COLLECT_STATES.IDLE;
        patch.reason = '';
        patch.stage = '';
      }
      return emit(patch);
    } catch (error) {
      return emit({
        checking: false,
        dedupe: { status: 'unreachable', error: error.message },
        manualFolders: [],
        selectedTargetCoreId: '',
        recommendedManualMatch: null,
      });
    }
  }

  async function triggerBlocked(reason, source = 'tb_collector') {
    try {
      await callSw(MSG.RISK_TRIGGER_BREAK, {
        platform: 'tb',
        shopKey: 'tb:collect',
        reason,
        source,
      });
    } catch {
      // 即使 SW 存储异常也保持页面本地阻断态
    }
    return emit({
      status: COLLECT_STATES.BLOCKED,
      jobId: null,
      reason,
      stage: '风控/登录阻断',
    });
  }

  async function startCollect({
    itemId,
    scopes,
    includeMain,
    includeSku,
    includeDetail,
    includeVideos,
    retryFailedOnly = false,
    targetCoreId,
    assetMergeMode,
  } = {}) {
    const targetItemId = itemId || state.itemId || extractTbItemId(getPageUrl());
    if (!targetItemId) {
      return emit({ status: COLLECT_STATES.FAILED, reason: '未能从当前网址识别淘宝/天猫商品 ID' });
    }

    const alreadyBound = Boolean(state.dedupe?.exists || state.dedupe?.collected);
    const resolvedTargetCoreId = alreadyBound
      ? null
      : (String(targetCoreId ?? state.selectedTargetCoreId ?? '').trim() || null);
    const resolvedMergeMode = resolvedTargetCoreId
      ? (String(assetMergeMode ?? state.assetMergeMode ?? ASSET_MERGE_MODES.APPEND).trim().toLowerCase() ===
        ASSET_MERGE_MODES.REPLACE
          ? ASSET_MERGE_MODES.REPLACE
          : ASSET_MERGE_MODES.APPEND)
      : null;

    const resolvedScope = normalizeCollectScope(scopes, {
      includeMain,
      includeSku,
      includeDetail,
      includeVideos,
    });
    if (!hasAnyCollectScope(resolvedScope)) {
      return emit({
        status: COLLECT_STATES.FAILED,
        itemId: targetItemId,
        collectScope: resolvedScope,
        includeVideos: false,
        reason: '请至少勾选一项要采集的资源（主图 / SKU / 详情 / 视频）',
      });
    }

    emit({
      status: COLLECT_STATES.PRECHECK,
      itemId: targetItemId,
      collectScope: resolvedScope,
      includeVideos: resolvedScope.video,
      reason: '',
      stage: '校验全局风控与页面门禁',
      percent: 0,
      missing: [],
      failed: [],
    });

    // 1. 检查全局熔断态
    try {
      const riskState = await callSw(MSG.RISK_GET_STATE);
      const tbBreak = riskState?.breaks?.['tb:collect'] || riskState?.breaks?.tb;
      if (tbBreak?.broken) {
        return emit({
          status: COLLECT_STATES.BLOCKED,
          reason: tbBreak.reason || '淘宝采集通道处于全局风控熔断态，请人工解除后再试',
        });
      }
    } catch {
      // 本地服务或状态未就绪时继续执行页内门禁
    }

    // 2. 读取 MAIN world 风险信号与上下文（只读）
    let snapshot;
    try {
      snapshot = await runMainWorldProbe();
    } catch (error) {
      return emit({
        status: COLLECT_STATES.FAILED,
        reason: error?.message || '页面只读探针执行失败',
      });
    }

    const riskReason = detectTbRiskReason(snapshot?.risk);
    if (riskReason) {
      return triggerBlocked(riskReason, 'tb_page_risk');
    }

    // 3. 检查淘宝登录态 Cookie 名称（经 SW，绝不读值）
    let loginCookieNames = [];
    try {
      const loginState = await callSw(MSG.CHECK_TB_LOGIN_COOKIES);
      if (!loginState?.logged) {
        return triggerBlocked('淘宝登录态失效（未检测到登录会话），请人工确认登录后重试', 'tb_login_check');
      }
      loginCookieNames = Array.isArray(loginState.cookieNames)
        ? loginState.cookieNames
        : (Array.isArray(loginState.matchedNames)
          ? loginState.matchedNames
          : (Array.isArray(loginState.matchedCookies) ? loginState.matchedCookies : ['unb', 'cookie2']));
    } catch (error) {
      return emit({
        status: COLLECT_STATES.FAILED,
        reason: `登录态检测失败：${error.message}`,
      });
    }

    if (!snapshot?.contextJson) {
      return emit({
        status: COLLECT_STATES.FAILED,
        reason: '页面未暴露 __ICE_APP_CONTEXT__，请等待页面加载完成后重试',
      });
    }

    const summary = summarizeContextFacts(snapshot.contextJson);
    if (summary?.itemId && summary.itemId !== targetItemId) {
      return emit({
        status: COLLECT_STATES.FAILED,
        reason: `商品 ID 不匹配：网址 ${targetItemId}，页面上下文 ${summary.itemId}`,
      });
    }

    // 4. 读取详情图（仅当勾选「详情」时执行）：优先复用当前商品页被动捕获的 getdesc 响应（0 次额外淘宝请求）；
    // 仅在同页未捕获或 layout 为空时，才回退后台打开 pcADescUrl（读完自动关闭）。
    let descPayload = null;
    let descError = '';
    if (resolvedScope.detail) {
      const inlineRaw = typeof snapshot.descPayload === 'string' ? snapshot.descPayload.trim() : '';
      if (inlineRaw) {
        const inlineRisk = detectDescRiskReason(inlineRaw);
        if (inlineRisk) {
          return triggerBlocked(inlineRisk, 'tb_desc_inline');
        }
        if (hasUsableDescLayout(inlineRaw)) {
          descPayload = inlineRaw;
          emit({ stage: '已复用当前商品页详情响应（0 次额外淘宝调用）' });
        }
      }

      if (!descPayload) {
        const descUrl = extractDescUrlFromContext(snapshot.contextJson);
        if (descUrl) {
          emit({ stage: '后台打开详情页读取详情图（读完自动关闭）' });
          let descResult;
          try {
            descResult = await captureDesc(descUrl);
          } catch (error) {
            descResult = { ok: false, payload: null, error: error?.message || String(error) };
          }
          if (descResult?.riskReason) {
            return triggerBlocked(descResult.riskReason, 'tb_desc_mtop');
          }
          if (descResult?.ok) {
            descPayload = descResult.payload;
          } else {
            descError = descResult?.error || '详情数据读取失败';
          }
        } else {
          descError = '页面上下文未提供 pcADescUrl';
        }
      }
    }

    // 5. 提交给本地服务后台流式下载（绝不自动打包）
    emit({
      status: COLLECT_STATES.COLLECTING,
      stage: '提交采集任务，等待流式下载进度...',
      percent: 5,
    });

    try {
      const ingestPayload = {
        item_id: targetItemId,
        page_url: getPageUrl(),
        context_json: snapshot.contextJson,
        desc_payload: descPayload,
        desc_error: descError,
        video_urls: resolvedScope.video ? snapshot.videoUrls || [] : [],
        page_video_urls: resolvedScope.video ? snapshot.videoUrls || [] : [],
        cookie_names: loginCookieNames,
        risk_signals: snapshot.risk || {},
        scopes: resolvedScope,
        include_main: resolvedScope.main,
        include_sku: resolvedScope.sku,
        include_detail: resolvedScope.detail,
        include_videos: resolvedScope.video,
        retry_failed_only: Boolean(retryFailedOnly),
      };
      if (resolvedTargetCoreId) {
        ingestPayload.target_core_id = resolvedTargetCoreId;
        ingestPayload.asset_merge_mode = resolvedMergeMode;
      }
      const ingestResp = await callSw(MSG.COLLECT_TB_START, ingestPayload);

      const directStatus = String(ingestResp?.status || '').toUpperCase();
      if (directStatus === 'SKIPPED') {
        return emit({
          status: COLLECT_STATES.SKIPPED,
          jobId: null,
          coreId: ingestResp.core_id || state.coreId,
          packId: ingestResp.pack_id || null,
          reason: ingestResp.reason || '线上内容指纹无变化，跳过重复下载',
          percent: 100,
        });
      }
      if (directStatus === 'BLOCKED') {
        return emit({
          status: COLLECT_STATES.BLOCKED,
          jobId: null,
          coreId: null,
          packId: null,
          reason: ingestResp.reason || '后端门禁拦截，已停止采集',
          percent: 100,
        });
      }
      if (directStatus === 'FAILED') {
        return emit({
          status: COLLECT_STATES.FAILED,
          jobId: null,
          reason: ingestResp.reason || ingestResp.error || '采集任务启动失败',
          percent: 100,
        });
      }

      return emit({
        jobId: ingestResp?.job_id || ingestResp?.jobId || null,
        coreId: ingestResp?.core_id || state.coreId,
        stage: ingestResp?.stage || '正在下载商品素材...',
      });
    } catch (error) {
      return emit({
        status: COLLECT_STATES.FAILED,
        reason: error?.message || '启动本地采集任务失败',
      });
    }
  }

  function handleProgressMessage(rawMsg) {
    if (!rawMsg || rawMsg.type !== MSG.COLLECT_JOB_PROGRESS) return state;
    const msg =
      rawMsg.event && typeof rawMsg.event === 'object'
        ? { ...rawMsg, ...rawMsg.event }
        : rawMsg;
    if (state.jobId && msg.job_id && msg.job_id !== state.jobId) return state;

    const rawStatus = String(msg.status || '').toUpperCase();
    const counts = {
      main: msg.stats?.main ?? msg.counts?.main ?? state.counts.main,
      main_3x4: msg.stats?.main_3x4 ?? msg.counts?.main_3x4 ?? state.counts.main_3x4,
      sku: msg.stats?.sku ?? msg.counts?.sku ?? state.counts.sku,
      detail: msg.stats?.detail ?? msg.counts?.detail ?? state.counts.detail,
      video: msg.stats?.video ?? msg.counts?.video ?? state.counts.video,
    };
    const totals = {
      main: msg.totals?.main ?? state.totals.main,
      main_3x4: msg.totals?.main_3x4 ?? state.totals.main_3x4,
      sku: msg.totals?.sku ?? state.totals.sku,
      detail: msg.totals?.detail ?? state.totals.detail,
      video: msg.totals?.video ?? state.totals.video,
    };

    let percent = state.percent;
    if (typeof msg.percent === 'number') {
      percent = Math.max(0, Math.min(100, Math.round(msg.percent)));
    } else if (typeof msg.completed === 'number' && typeof msg.total === 'number' && msg.total > 0) {
      percent = Math.max(0, Math.min(100, Math.round((msg.completed / msg.total) * 100)));
    }

    const patch = {
      stage: msg.stage || msg.message || state.stage,
      percent,
      counts,
      totals,
      coreId: msg.core_id || state.coreId,
      packId: msg.pack_id || state.packId,
      missing: Array.isArray(msg.missing) ? msg.missing : state.missing,
      failed: Array.isArray(msg.failed) ? msg.failed : state.failed,
    };

    if (rawStatus === 'COMPLETE' || rawStatus === 'DONE') {
      const boundPatch = {};
      if (state.selectedTargetCoreId && patch.coreId === state.selectedTargetCoreId) {
        const matched = state.manualFolders.find(
          (f) => String(f.core_id || f.id || '') === state.selectedTargetCoreId,
        );
        boundPatch.dedupe = {
          ...(state.dedupe || {}),
          exists: true,
          core_id: patch.coreId,
          title: matched?.title || state.dedupe?.title || patch.coreId,
        };
        boundPatch.manualFolders = state.manualFolders.filter(
          (f) => String(f.core_id || f.id || '') !== state.selectedTargetCoreId,
        );
        boundPatch.selectedTargetCoreId = '';
      }
      return emit({
        ...patch,
        ...boundPatch,
        status: COLLECT_STATES.COMPLETE,
        percent: 100,
        jobId: null,
        reason: msg.reason || '',
      });
    }
    if (rawStatus === 'PARTIAL') {
      const boundPatch = {};
      if (state.selectedTargetCoreId && patch.coreId === state.selectedTargetCoreId) {
        const matched = state.manualFolders.find(
          (f) => String(f.core_id || f.id || '') === state.selectedTargetCoreId,
        );
        boundPatch.dedupe = {
          ...(state.dedupe || {}),
          exists: true,
          core_id: patch.coreId,
          title: matched?.title || state.dedupe?.title || patch.coreId,
        };
        boundPatch.manualFolders = state.manualFolders.filter(
          (f) => String(f.core_id || f.id || '') !== state.selectedTargetCoreId,
        );
        boundPatch.selectedTargetCoreId = '';
      }
      return emit({
        ...patch,
        ...boundPatch,
        status: COLLECT_STATES.PARTIAL,
        percent: 100,
        jobId: null,
        reason: msg.reason || '部分素材下载失败，可点击重试失败项',
      });
    }
    if (rawStatus === 'SKIPPED') {
      return emit({
        ...patch,
        status: COLLECT_STATES.SKIPPED,
        percent: 100,
        jobId: null,
        reason: msg.reason || '商品内容指纹一致，跳过重复下载',
      });
    }
    if (rawStatus === 'BLOCKED') {
      return emit({
        ...patch,
        status: COLLECT_STATES.BLOCKED,
        jobId: null,
        reason: msg.reason || '采集中途命中风控，已立即停止',
      });
    }
    if (rawStatus === 'FAILED') {
      return emit({
        ...patch,
        status: COLLECT_STATES.FAILED,
        jobId: null,
        reason: msg.error || msg.reason || '采集任务失败',
      });
    }
    if (rawStatus === 'CANCELLED') {
      return emit({
        ...patch,
        status: COLLECT_STATES.IDLE,
        jobId: null,
        reason: '已取消采集',
      });
    }
    return emit({
      ...patch,
      status: COLLECT_STATES.COLLECTING,
    });
  }

  async function cancelCollect() {
    const jobId = state.jobId;
    if (jobId) {
      try {
        await callSw(MSG.COLLECT_JOB_CANCEL, { job_id: jobId });
      } catch {
        // ignore cancel error
      }
    }
    return emit({
      status: COLLECT_STATES.IDLE,
      jobId: null,
      stage: '',
      percent: 0,
      reason: '',
    });
  }

  async function resetBlocked() {
    try {
      await callSw(MSG.RISK_RESET_MANUAL, { shopKey: 'tb:collect' });
    } catch {
      // ignore
    }
    return emit({
      status: COLLECT_STATES.IDLE,
      reason: '',
      stage: '',
    });
  }

  return {
    getState: () => state,
    checkDedupe,
    startCollect,
    handleProgressMessage,
    cancelCollect,
    resetBlocked,
    setTargetCoreId,
    setAssetMergeMode,
  };
}
