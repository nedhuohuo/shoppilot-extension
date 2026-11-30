/**
 * 在抖音标签页的 MAIN world 中执行的数据采集函数。
 * 注意：chrome.scripting.executeScript 要求 func 完全自包含，不能依赖外部模块变量。
 */
export function extractDouyinPageData() {
  const MAX_DEPTH = 8;

  function safeClone(val, depth = 0, seen = new WeakSet()) {
    if (depth > MAX_DEPTH) return '[MaxDepth]';
    if (val === null || val === undefined) return val;
    const t = typeof val;
    if (t === 'string' || t === 'number' || t === 'boolean') return val;
    if (t === 'bigint') return val.toString();
    if (t !== 'object') return undefined;

    // 跳过 DOM 节点和 Window 对象，避免循环或巨大序列化开销
    if (typeof Node !== 'undefined' && val instanceof Node) return undefined;
    if (val === window || val === document) return undefined;

    if (seen.has(val)) return undefined;
    seen.add(val);

    if (Array.isArray(val)) {
      const out = [];
      const limit = Math.min(val.length, 40);
      for (let i = 0; i < limit; i += 1) {
        try {
          const cloned = safeClone(val[i], depth + 1, seen);
          if (cloned !== undefined) out.push(cloned);
        } catch {
          // 忽略单个不可读元素
        }
      }
      return out;
    }

    const out = {};
    let keys;
    try {
      keys = Object.keys(val);
    } catch {
      return undefined;
    }
    for (let i = 0; i < keys.length && i < 60; i += 1) {
      const key = keys[i];
      try {
        const cloned = safeClone(val[key], depth + 1, seen);
        if (cloned !== undefined) out[key] = cloned;
      } catch {
        // 忽略不可读 getter
      }
    }
    return out;
  }

  function extractAwemeIdFromLocation() {
    try {
      const params = new URLSearchParams(window.location.search);
      const modalId = params.get('modal_id');
      if (modalId && /^\d+$/.test(modalId)) return modalId;
      const vid = params.get('vid');
      if (vid && /^\d+$/.test(vid)) return vid;
    } catch {
      // ignore
    }

    const pathname = window.location.pathname || '';
    const patterns = [
      /\/video\/(\d+)/,
      /\/note\/(\d+)/,
      /\/slides\/(\d+)/,
      /\/share\/video\/(\d+)/,
      /\/share\/note\/(\d+)/,
    ];
    for (const re of patterns) {
      const m = pathname.match(re);
      if (m && m[1]) return m[1];
    }
    return null;
  }

  function getAwemeId(obj) {
    if (!obj || typeof obj !== 'object') return '';
    const raw = obj.awemeId ?? obj.aweme_id;
    if (raw === null || raw === undefined) return '';
    const str = String(raw).trim();
    return /^\d{6,}$/.test(str) ? str : '';
  }

  function isAwemeObject(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    if (typeof Node !== 'undefined' && obj instanceof Node) return false;

    const id = getAwemeId(obj);
    const video = obj.video;
    const hasVideo = Boolean(
      video &&
      typeof video === 'object' &&
      (
        Array.isArray(video.bitRateList) ||
        Array.isArray(video.bit_rate) ||
        video.playAddr ||
        video.play_addr ||
        video.playAddrH264 ||
        video.play_addr_h264 ||
        video.playApi ||
        video.play_api
      ),
    );

    const awemeType = Number(obj.awemeType ?? obj.aweme_type);
    const hasImages =
      awemeType === 68 ||
      awemeType === 150 ||
      (Array.isArray(obj.images) && obj.images.length > 0) ||
      (Array.isArray(obj.image_post_info?.images) && obj.image_post_info.images.length > 0);

    if (id && (hasVideo || hasImages)) return true;
    if (hasVideo && (typeof obj.desc === 'string' || obj.authorInfo || obj.author)) return true;
    return false;
  }

  function pickAwemeFields(aweme) {
    const out = {};
    const id = getAwemeId(aweme);
    if (id) out.awemeId = id;

    const awemeType = aweme.awemeType ?? aweme.aweme_type;
    if (awemeType !== undefined && awemeType !== null) out.awemeType = awemeType;

    if (typeof aweme.desc === 'string') out.desc = aweme.desc;
    if (typeof aweme.description === 'string') out.description = aweme.description;
    if (typeof aweme.previewTitle === 'string') out.previewTitle = aweme.previewTitle;
    if (typeof aweme.preview_title === 'string') out.preview_title = aweme.preview_title;
    if (typeof aweme.itemTitle === 'string') out.itemTitle = aweme.itemTitle;
    if (typeof aweme.item_title === 'string') out.item_title = aweme.item_title;
    if (aweme.duration !== undefined) out.duration = Number(aweme.duration) || 0;

    const author = aweme.authorInfo || aweme.author;
    if (author && typeof author === 'object') {
      out.authorInfo = {
        nickname: typeof author.nickname === 'string' ? author.nickname : '',
        uniqueId: typeof (author.uniqueId || author.unique_id) === 'string'
          ? (author.uniqueId || author.unique_id)
          : '',
      };
    }

    if (aweme.video && typeof aweme.video === 'object') {
      const v = aweme.video;
      const videoOut = {
        width: Number(v.width) || 0,
        height: Number(v.height) || 0,
        duration: Number(v.duration) || 0,
      };
      if (v.vid) videoOut.vid = String(v.vid);
      if (Array.isArray(v.bitRateList)) videoOut.bitRateList = safeClone(v.bitRateList);
      if (Array.isArray(v.bit_rate)) videoOut.bit_rate = safeClone(v.bit_rate);
      if (v.playAddr) videoOut.playAddr = safeClone(v.playAddr);
      if (v.play_addr) videoOut.play_addr = safeClone(v.play_addr);
      if (v.playAddrH264) videoOut.playAddrH264 = safeClone(v.playAddrH264);
      if (v.play_addr_h264) videoOut.play_addr_h264 = safeClone(v.play_addr_h264);
      if (v.playAddr265) videoOut.playAddr265 = safeClone(v.playAddr265);
      if (v.play_addr_265) videoOut.play_addr_265 = safeClone(v.play_addr_265);
      if (v.playAddrBytevc1) videoOut.playAddrBytevc1 = safeClone(v.playAddrBytevc1);
      if (v.play_addr_bytevc1) videoOut.play_addr_bytevc1 = safeClone(v.play_addr_bytevc1);
      if (typeof v.playApi === 'string') videoOut.playApi = v.playApi;
      if (typeof v.play_api === 'string') videoOut.play_api = v.play_api;
      out.video = videoOut;
    }

    const rawImages = Array.isArray(aweme.images)
      ? aweme.images
      : Array.isArray(aweme.image_post_info?.images)
        ? aweme.image_post_info.images
        : null;
    if (rawImages) {
      out.images = rawImages.slice(0, 50).map((img) => ({
        clipType: img?.clipType ?? img?.clip_type ?? 0,
        video: Boolean(img?.video),
      }));
    }

    return out;
  }

  function getViewportScore(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return 0;
    try {
      const rect = el.getBoundingClientRect();
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
      const vh = window.innerHeight || document.documentElement.clientHeight || 720;
      const visibleW = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
      const visibleH = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
      const visibleArea = visibleW * visibleH;
      if (visibleArea <= 0) return -50;

      let score = 0;
      if (rect.width >= 100 && rect.height >= 100) score += 60;
      // 检查是否覆盖视口中心附近
      const cx = vw / 2;
      const cy = vh / 2;
      if (rect.left <= cx && rect.right >= cx && rect.top <= cy && rect.bottom >= cy) {
        score += 40;
      }
      score += Math.min(40, Math.round((visibleArea / (vw * vh)) * 40));
      return score;
    } catch {
      return 0;
    }
  }

  function findReactFiberOnElement(startEl) {
    let el = startEl;
    let hops = 0;
    while (el && hops < 12) {
      try {
        const keys = Object.keys(el);
        for (const k of keys) {
          if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) {
            return el[k];
          }
        }
      } catch {
        // ignore
      }
      el = el.parentElement;
      hops += 1;
    }
    return null;
  }

  function collectAwemeFromObject(obj, targetId, depth = 0, seen = new WeakSet(), out = []) {
    if (!obj || typeof obj !== 'object' || depth > 2 || out.length >= 6) return out;
    if (typeof Node !== 'undefined' && obj instanceof Node) return out;
    if (seen.has(obj)) return out;
    seen.add(obj);

    if (isAwemeObject(obj)) {
      out.push(obj);
      return out;
    }

    if (Array.isArray(obj)) {
      if (targetId) {
        for (let i = 0; i < obj.length && i < 60; i += 1) {
          const item = obj[i];
          if (isAwemeObject(item) && getAwemeId(item) === targetId) {
            out.push(item);
            return out;
          }
        }
      }
      return out;
    }

    const priorityKeys = [
      'awemeInfo',
      'awemeDetail',
      'aweme_detail',
      'aweme',
      'currentAweme',
      'activeAweme',
      'videoDetail',
      'itemInfo',
      'item',
      'detail',
      'data',
      'info',
      'awemeList',
      'list',
      'items',
    ];

    for (const key of priorityKeys) {
      try {
        if (key in obj && obj[key] && typeof obj[key] === 'object') {
          collectAwemeFromObject(obj[key], targetId, depth + 1, seen, out);
        }
      } catch {
        // ignore
      }
    }

    if (depth === 0 && !out.length) {
      let keys;
      try {
        keys = Object.keys(obj);
      } catch {
        return out;
      }
      for (let i = 0; i < keys.length && i < 25; i += 1) {
        const k = keys[i];
        if (k === 'children' || k === 'ref' || k === 'style') continue;
        try {
          const v = obj[k];
          if (v && typeof v === 'object' && isAwemeObject(v)) {
            out.push(v);
          }
        } catch {
          // ignore
        }
      }
    }

    return out;
  }

  function scanTreeForAwemes(root, maxNodes = 1800) {
    const found = [];
    const seen = new WeakSet();
    const stack = [{ node: root, depth: 0 }];
    let visited = 0;

    while (stack.length > 0 && visited < maxNodes && found.length < 20) {
      const { node, depth } = stack.pop();
      if (!node || typeof node !== 'object' || depth > 10) continue;
      if (typeof Node !== 'undefined' && node instanceof Node) continue;
      if (seen.has(node)) continue;
      seen.add(node);
      visited += 1;

      if (isAwemeObject(node)) {
        found.push(node);
        continue;
      }

      if (Array.isArray(node)) {
        const len = Math.min(node.length, 40);
        for (let i = len - 1; i >= 0; i -= 1) {
          if (node[i] && typeof node[i] === 'object') {
            stack.push({ node: node[i], depth: depth + 1 });
          }
        }
      } else {
        let keys;
        try {
          keys = Object.keys(node);
        } catch {
          continue;
        }
        for (let i = 0; i < keys.length && i < 60; i += 1) {
          const k = keys[i];
          if (k === 'comments' || k === 'commentList' || k === 'suggestWords') continue;
          try {
            const child = node[k];
            if (child && typeof child === 'object') {
              stack.push({ node: child, depth: depth + 1 });
            }
          } catch {
            // ignore
          }
        }
      }
    }

    return found;
  }

  const urlAwemeId = extractAwemeIdFromLocation();
  const result = {
    meta: {
      platform: 'douyin',
      origin: window.location.origin,
      pathname: window.location.pathname,
      urlAwemeId,
      title: document.title,
      capturedAt: new Date().toISOString(),
    },
    fiberCandidates: [],
    renderDataCandidates: [],
    routerDataCandidates: [],
    stateCandidates: [],
    domVideos: [],
    domMeta: {
      desc: '',
      author: '',
    },
  };

  // 1. 采集页面 <video> 及 <source> 信息并计算活跃得分
  const scoredStartElements = [];
  const seenElements = new Set();

  function addStartElement(el, score, tag) {
    if (!el || seenElements.has(el)) return;
    seenElements.add(el);
    scoredStartElements.push({ el, score, tag });
  }

  try {
    const videos = Array.from(document.querySelectorAll('video'));
    videos.forEach((v, index) => {
      const vpScore = getViewportScore(v);
      const isPlaying = !v.paused && !v.ended && v.readyState >= 2;
      const inActiveFeed = Boolean(v.closest('[data-e2e="feed-active-video"]'));
      const inModal = Boolean(v.closest('[role="dialog"], [data-e2e*="modal"], [id*="modal"]'));

      let score = vpScore;
      if (isPlaying) score += 80;
      if (inActiveFeed) score += 50;
      if (inModal && urlAwemeId) score += 60;
      if (v.videoWidth > 0 && v.videoHeight > 0) score += 20;

      const sources = Array.from(v.querySelectorAll('source'))
        .map((s) => s.getAttribute('src') || s.src || '')
        .filter(Boolean);

      result.domVideos.push({
        index,
        src: v.getAttribute('src') || '',
        currentSrc: v.currentSrc || '',
        sources,
        videoWidth: v.videoWidth || 0,
        videoHeight: v.videoHeight || 0,
        duration: Number.isFinite(v.duration) ? v.duration : null,
        paused: v.paused,
        inActiveFeed,
        inModal,
        score,
      });

      addStartElement(v, score + 30, 'video');
    });
  } catch (err) {
    result.domVideos = [{ error: String(err) }];
  }

  // 2. 补充常见抖音容器选择器（覆盖图文笔记或暂停态视频）
  const containerSelectors = [
    { selector: '[data-e2e="feed-active-video"]', bonus: 90 },
    { selector: '[data-e2e="video-player-container"]', bonus: 60 },
    { selector: '[data-e2e="detail-video-info"]', bonus: 55 },
    { selector: '[data-e2e="note-detail-container"]', bonus: 70 },
    { selector: '[data-e2e="image-slider"]', bonus: 65 },
    { selector: 'xg-video-container', bonus: 40 },
    { selector: '.xgplayer', bonus: 35 },
  ];

  for (const { selector, bonus } of containerSelectors) {
    try {
      const nodes = document.querySelectorAll(selector);
      for (const el of nodes) {
        const vpScore = getViewportScore(el);
        addStartElement(el, vpScore + bonus, selector);
      }
    } catch {
      // ignore
    }
  }

  scoredStartElements.sort((a, b) => b.score - a.score);

  // 3. 沿 React Fiber 向上查找 awemeInfo / awemeDetail
  const fiberById = new Map();
  let anonymousIndex = 0;

  for (const { el, score, tag } of scoredStartElements.slice(0, 12)) {
    const startFiber = findReactFiberOnElement(el);
    if (!startFiber) continue;

    let fiber = startFiber;
    let depth = 0;
    while (fiber && depth < 60) {
      const foundHere = [];

      if (fiber.memoizedProps && typeof fiber.memoizedProps === 'object') {
        collectAwemeFromObject(fiber.memoizedProps, urlAwemeId, 0, new WeakSet(), foundHere);
      }
      if (!foundHere.length && fiber.pendingProps && typeof fiber.pendingProps === 'object') {
        collectAwemeFromObject(fiber.pendingProps, urlAwemeId, 0, new WeakSet(), foundHere);
      }
      if (!foundHere.length && fiber.memoizedState) {
        let stateNode = fiber.memoizedState;
        let stateHops = 0;
        while (stateNode && stateHops < 20 && !foundHere.length) {
          const val = stateNode.memoizedState;
          if (val && typeof val === 'object') {
            collectAwemeFromObject(val, urlAwemeId, 0, new WeakSet(), foundHere);
          }
          stateNode = stateNode.next;
          stateHops += 1;
        }
      }

      for (const aweme of foundHere) {
        const id = getAwemeId(aweme) || `anon_${anonymousIndex++}`;
        const candidateScore = score - depth; // 离目标 DOM 越近权重越高
        const existing = fiberById.get(id);
        if (!existing || candidateScore > existing.score) {
          fiberById.set(id, {
            score: candidateScore,
            from: tag,
            aweme: pickAwemeFields(aweme),
          });
        }
      }

      fiber = fiber.return;
      depth += 1;
    }
  }

  result.fiberCandidates = Array.from(fiberById.values()).sort((a, b) => b.score - a.score);

  // 4. 检查 <script id="RENDER_DATA">
  try {
    const renderScript = document.getElementById('RENDER_DATA');
    if (renderScript && renderScript.textContent) {
      const rawText = renderScript.textContent.trim();
      let parsed = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = JSON.parse(decodeURIComponent(rawText));
      }
      if (parsed && typeof parsed === 'object') {
        const awemes = scanTreeForAwemes(parsed);
        result.renderDataCandidates = awemes.map((aweme, idx) => ({
          score: 50 - idx,
          aweme: pickAwemeFields(aweme),
        }));
      }
    }
  } catch {
    // ignore RENDER_DATA parse errors
  }

  // 5. 检查 window._ROUTER_DATA（常见于移动版 / 分享页 / SSR 详情页）
  try {
    if (window._ROUTER_DATA && typeof window._ROUTER_DATA === 'object') {
      const awemes = scanTreeForAwemes(window._ROUTER_DATA);
      result.routerDataCandidates = awemes.map((aweme, idx) => ({
        score: 60 - idx,
        aweme: pickAwemeFields(aweme),
      }));
    }
  } catch {
    // ignore
  }

  // 6. 检查 window.__INITIAL_STATE__ / window.SIGI_STATE
  try {
    for (const globalKey of ['__INITIAL_STATE__', 'SIGI_STATE']) {
      const data = window[globalKey];
      if (data && typeof data === 'object') {
        const awemes = scanTreeForAwemes(data);
        for (let i = 0; i < awemes.length; i += 1) {
          result.stateCandidates.push({
            score: 40 - i,
            aweme: pickAwemeFields(awemes[i]),
          });
        }
      }
    }
  } catch {
    // ignore
  }

  // 7. 采集 DOM 文案元数据（供纯 <video> 兜底时生成文件名）
  try {
    const activeContainer =
      document.querySelector('[data-e2e="feed-active-video"]') ||
      document.querySelector('[data-e2e="detail-video-info"]') ||
      document;

    const descEl =
      activeContainer.querySelector('[data-e2e="video-desc"]') ||
      document.querySelector('[data-e2e="video-desc"]');
    if (descEl && descEl.textContent) {
      result.domMeta.desc = descEl.textContent.trim();
    }

    const authorEl =
      activeContainer.querySelector('[data-e2e="feed-video-nickname"]') ||
      document.querySelector('[data-e2e="feed-video-nickname"]') ||
      document.querySelector('[data-e2e="user-info-nickname"]');
    if (authorEl && authorEl.textContent) {
      result.domMeta.author = authorEl.textContent.trim().replace(/^@/, '');
    }
  } catch {
    // ignore
  }

  return result;
}
