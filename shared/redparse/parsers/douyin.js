import {
  normalizeCodec,
  getResolutionLabel,
  sortVariants,
  markRecommended,
} from './video.js';

const NON_PROGRESSIVE_FORMATS = new Set(['dash', 'hls', 'm3u8', 'mpd']);

/**
 * 规范化抖音媒体链接：
 * - 补全协议相对 URL（//v26-web.douyinvod.com/... -> https://...）
 * - 将带水印的 /playwm/ 替换为无水印的 /play/
 * - 过滤 blob: 以及非直链的清单文件（.m3u8 / .mpd）
 */
export function normalizeDouyinUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let url = rawUrl.trim();
  if (!url) return '';

  if (url.startsWith('//')) {
    url = `https:${url}`;
  }

  if (!/^https?:\/\//i.test(url)) {
    return '';
  }

  const pathPart = url.split('?')[0].toLowerCase();
  if (pathPart.endsWith('.m3u8') || pathPart.endsWith('.mpd')) {
    return '';
  }

  // 抖音分享页常返回 /playwm/，替换为 /play/ 获取无水印版本
  if (url.includes('/playwm/')) {
    url = url.replace('/playwm/', '/play/');
  }

  return url;
}

function collectUrlsFromPlayAddr(playAddr) {
  const urls = [];
  let dataSize = 0;
  let width = 0;
  let height = 0;

  if (!playAddr) {
    return { urls, dataSize, width, height };
  }

  if (typeof playAddr === 'string') {
    const u = normalizeDouyinUrl(playAddr);
    if (u) urls.push(u);
    return { urls, dataSize, width, height };
  }

  if (Array.isArray(playAddr)) {
    for (const entry of playAddr) {
      if (typeof entry === 'string') {
        const u = normalizeDouyinUrl(entry);
        if (u) urls.push(u);
      } else if (entry && typeof entry === 'object') {
        const direct = normalizeDouyinUrl(entry.src || entry.url);
        if (direct) urls.push(direct);

        const nestedList = entry.urlList || entry.url_list;
        if (Array.isArray(nestedList)) {
          for (const item of nestedList) {
            const u = normalizeDouyinUrl(item);
            if (u) urls.push(u);
          }
        }

        if (!dataSize) dataSize = Number(entry.dataSize || entry.data_size) || 0;
        if (!width) width = Number(entry.width) || 0;
        if (!height) height = Number(entry.height) || 0;
      }
    }
    return { urls, dataSize, width, height };
  }

  if (typeof playAddr === 'object') {
    dataSize = Number(playAddr.dataSize || playAddr.data_size) || 0;
    width = Number(playAddr.width) || 0;
    height = Number(playAddr.height) || 0;

    const direct = normalizeDouyinUrl(playAddr.src || playAddr.url);
    if (direct) urls.push(direct);

    const list = playAddr.urlList || playAddr.url_list;
    if (Array.isArray(list)) {
      for (const item of list) {
        const u = normalizeDouyinUrl(item);
        if (u) urls.push(u);
      }
    }
  }

  return { urls, dataSize, width, height };
}

const DIRECT_CDN_DOMAINS = [
  'douyinvod.com',
  'zjcdn.com',
  'bytevcloudcdn.com',
  'volccdn.com',
  'bytecdn.cn',
  'toutiaovod.com',
  'bytefcdn.com',
  'bytefcdnrd.com',
  'snssdk.com',
  'ixigua.com',
];

function scoreDouyinUrl(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    let score = 50;

    if (pathname.includes('/aweme/v1/play')) {
      score = 10; // 302 跳转接口容易慢或触发风控，放最后作兜底
    } else if (DIRECT_CDN_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))) {
      score = 100; // 直连视频 CDN 优先
    }

    if (parsed.protocol === 'https:') {
      score += 5;
    }
    return score;
  } catch {
    return 0;
  }
}

export function prioritizeDouyinUrls(urls) {
  const deduped = dedupeUrlList(urls);
  return deduped
    .map((url, idx) => ({ url, idx, score: scoreDouyinUrl(url) }))
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
    .map((entry) => entry.url);
}

function dedupeUrlList(urls) {
  const seen = new Set();
  const out = [];
  for (const raw of urls) {
    const u = normalizeDouyinUrl(raw);
    if (!u || seen.has(u)) continue;
    seen.add(u);
    out.push(u);
  }
  return out;
}

function isNonProgressiveFormat(formatValue) {
  if (typeof formatValue !== 'string') return false;
  return NON_PROGRESSIVE_FORMATS.has(formatValue.trim().toLowerCase());
}

function resolveDouyinCodec(item) {
  const gearName = String(item?.gearName || item?.gear_name || '').toLowerCase();
  const rawVideoCodec = item?.videoCodec || item?.video_codec;
  const rawCodecType = item?.codecType ?? item?.codec_type;

  if (typeof rawVideoCodec === 'string' && rawVideoCodec.trim()) {
    return normalizeCodec(rawVideoCodec);
  }

  if (typeof rawCodecType === 'string' && rawCodecType.trim() && !/^\d+$/.test(rawCodecType.trim())) {
    return normalizeCodec(rawCodecType);
  }

  if (item?.isAv1 === 1 || item?.is_av1 === 1 || gearName.includes('av1')) {
    return normalizeCodec('av1');
  }

  if (gearName.includes('bytevc2') || gearName.includes('h266') || gearName.includes('vvc')) {
    return normalizeCodec('h266');
  }

  const isH265 = item?.isH265 ?? item?.is_h265;
  const isBytevc1 = item?.isBytevc1 ?? item?.is_bytevc1;

  if (isH265 === 2 || isBytevc1 === 2) {
    return normalizeCodec('h266');
  }
  if (
    isH265 === 1 ||
    isH265 === true ||
    isBytevc1 === 1 ||
    isBytevc1 === true ||
    gearName.includes('h265') ||
    gearName.includes('hevc') ||
    gearName.includes('bytevc1')
  ) {
    return normalizeCodec('h265');
  }

  if (typeof rawCodecType === 'number' || (typeof rawCodecType === 'string' && /^\d+$/.test(rawCodecType.trim()))) {
    const code = Number(rawCodecType);
    if (code === 0) return normalizeCodec('h264');
    if (code === 1) return normalizeCodec('h265');
    if (code === 2) return normalizeCodec('h266');
  }

  if (isH265 === 0 || isH265 === false || gearName.includes('h264') || gearName.includes('avc')) {
    return normalizeCodec('h264');
  }

  return normalizeCodec('h264');
}

function inferResolutionFromGearName(gearName) {
  if (!gearName || typeof gearName !== 'string') {
    return { label: '', estimatedPixels: 0 };
  }
  const match = gearName.match(/(2160|1440|1080|720|540|480|360)/);
  if (!match) {
    return { label: '', estimatedPixels: 0 };
  }
  const shortEdge = Number(match[1]);
  const longEdge = Math.round((shortEdge * 16) / 9);
  return {
    label: getResolutionLabel(shortEdge, longEdge),
    estimatedPixels: shortEdge * longEdge,
  };
}

function estimateDurationSecFromVideo(aweme) {
  const list = Array.isArray(aweme?.video?.bitRateList)
    ? aweme.video.bitRateList
    : Array.isArray(aweme?.video?.bit_rate)
      ? aweme.video.bit_rate
      : [];
  for (const item of list) {
    const bitrate = Number(item?.bitRate || item?.bit_rate) || 0;
    const size = Number(item?.dataSize || item?.data_size || item?.playAddr?.dataSize || item?.play_addr?.data_size) || 0;
    if (bitrate > 10_000 && size > 10_000) {
      const est = (size * 8) / bitrate;
      if (est >= 0.5 && est <= 86400) return est;
    }
  }
  return 0;
}

export function normalizeDouyinDurationMs(aweme, domVideos) {
  const sortedDom = Array.isArray(domVideos)
    ? [...domVideos]
        .filter((v) => Number.isFinite(Number(v?.duration)) && Number(v.duration) > 0 && Number(v.duration) < 86400)
        .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
    : [];
  const domDurationSec = sortedDom[0] ? Number(sortedDom[0].duration) : 0;

  const rawCandidates = [
    aweme?.duration,
    aweme?.video?.duration,
  ]
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v > 0);

  const raw = rawCandidates[0] || 0;
  if (!raw) {
    return domDurationSec > 0 ? Math.round(domDurationSec * 1000) : 0;
  }

  // 参考秒数：优先取当前激活 DOM <video> 时长，其次用码率与文件大小估算
  const refSec = domDurationSec > 0 ? domDurationSec : estimateDurationSecFromVideo(aweme);
  if (refSec > 0) {
    const refMs = refSec * 1000;
    // 兼容秒（raw*1000）、毫秒（raw）、微秒（raw/1000）三种单位
    const candidatesMs = [raw * 1000, raw, raw / 1000];
    let bestMs = candidatesMs[0];
    let bestRelErr = Infinity;
    for (const ms of candidatesMs) {
      const relErr = Math.abs(ms - refMs) / Math.max(refMs, 1000);
      if (relErr < bestRelErr) {
        bestRelErr = relErr;
        bestMs = ms;
      }
    }
    if (bestRelErr <= 0.5) {
      return Math.round(bestMs);
    }
    if (domDurationSec > 0) {
      return Math.round(domDurationSec * 1000);
    }
  }

  // 无参考值时的量级启发式判断：微秒 / 毫秒 / 秒
  if (raw >= 3_600_000) {
    return Math.round(raw / 1000);
  }
  return raw >= 1000 ? Math.round(raw) : Math.round(raw * 1000);
}

function normalizeBitRateItem(item, parentVideo, durationMs, index) {
  if (!item || typeof item !== 'object') return null;
  if (isNonProgressiveFormat(item.format)) return null;

  const addrInfo = collectUrlsFromPlayAddr(item.playAddr || item.play_addr);
  const playApiUrl = normalizeDouyinUrl(item.playApi || item.play_api);
  const allUrls = prioritizeDouyinUrls([
    ...addrInfo.urls,
    ...(playApiUrl ? [playApiUrl] : []),
  ]);

  if (!allUrls.length) return null;

  const width = Number(item.width) || addrInfo.width || 0;
  const height = Number(item.height) || addrInfo.height || 0;
  const gearName = String(item.gearName || item.gear_name || '');
  const gearHint = inferResolutionFromGearName(gearName);

  const resolutionLabel = getResolutionLabel(width, height) || gearHint.label;
  const pixels = width && height ? width * height : gearHint.estimatedPixels;
  const codec = resolveDouyinCodec(item);
  const bitrate = Number(item.bitRate || item.bit_rate) || 0;
  const sizeBytes = Number(item.dataSize || item.data_size) || addrInfo.dataSize || 0;
  const fps = Number(item.FPS ?? item.fps) || 0;
  const qualityType = item.qualityType ?? item.quality_type ?? '';
  const ext = typeof item.format === 'string' && item.format.trim()
    ? item.format.trim().toLowerCase()
    : 'mp4';

  const dimensionsLabel = width && height
    ? `${width}×${height}`
    : (parentVideo?.width && parentVideo?.height && !gearHint.label
      ? `${parentVideo.width}×${parentVideo.height}`
      : '');

  return {
    id: `dy_${codec.tag}_${width}x${height}_${gearName || qualityType || index}_${bitrate || sizeBytes}`,
    kind: 'stream',
    url: allUrls[0],
    backupUrls: allUrls.slice(1),
    width,
    height,
    pixels,
    resolutionLabel,
    dimensionsLabel,
    codec: codec.display,
    codecRaw: codec.raw,
    codecTag: codec.tag,
    compatRank: codec.compatRank,
    compatibilityNote: codec.note,
    bitrate,
    sizeBytes,
    durationMs,
    fps,
    ext,
    streamDesc: gearName || String(qualityType),
    recommended: false,
  };
}

function buildFallbackVariantFromPlayAddr(playAddr, codecKey, parentVideo, durationMs, extraUrls = []) {
  const addrInfo = collectUrlsFromPlayAddr(playAddr);
  const allUrls = prioritizeDouyinUrls([...addrInfo.urls, ...extraUrls]);
  if (!allUrls.length) return null;

  const width = addrInfo.width || Number(parentVideo?.width) || 0;
  const height = addrInfo.height || Number(parentVideo?.height) || 0;
  const codec = normalizeCodec(codecKey);
  const resolutionLabel = getResolutionLabel(width, height);

  return {
    id: `dy_fallback_${codec.tag}_${width}x${height}_${addrInfo.dataSize || 0}`,
    kind: 'stream',
    url: allUrls[0],
    backupUrls: allUrls.slice(1),
    width,
    height,
    pixels: width * height,
    resolutionLabel,
    dimensionsLabel: width && height ? `${width}×${height}` : '',
    codec: codec.display,
    codecRaw: codec.raw,
    codecTag: codec.tag,
    compatRank: codec.compatRank,
    compatibilityNote: codec.note,
    bitrate: 0,
    sizeBytes: addrInfo.dataSize || 0,
    durationMs,
    fps: 0,
    ext: 'mp4',
    streamDesc: codecKey,
    recommended: false,
  };
}

function dedupeDouyinVariants(variants) {
  const seenUrls = new Set();
  const seenSpecs = new Set();
  const out = [];

  for (const v of variants) {
    // 抖音同视频多个档位可能共享 /aweme/v1/play/ 路径但 query 不同，因此优先按完整 URL 去重
    const urlKey = v.url;
    if (seenUrls.has(urlKey)) continue;

    // 同一规格（编码 + 分辨率 + 码率 + 大小）去重，并把额外 URL 合并进 backupUrls
    const specKey =
      v.pixels > 0 && (v.bitrate > 0 || v.sizeBytes > 0)
        ? `${v.codecTag}_${v.width}x${v.height}_${v.bitrate}_${v.sizeBytes}`
        : null;

    if (specKey && seenSpecs.has(specKey)) {
      const existing = out.find(
        (item) =>
          `${item.codecTag}_${item.width}x${item.height}_${item.bitrate}_${item.sizeBytes}` === specKey,
      );
      if (existing) {
        const merged = prioritizeDouyinUrls([
          existing.url,
          ...existing.backupUrls,
          v.url,
          ...v.backupUrls,
        ]);
        existing.url = merged[0];
        existing.backupUrls = merged.slice(1);
      }
      seenUrls.add(urlKey);
      continue;
    }

    seenUrls.add(urlKey);
    if (specKey) seenSpecs.add(specKey);
    out.push(v);
  }

  return out;
}

export function inspectDouyinImageNote(aweme) {
  const rawImages = Array.isArray(aweme?.images)
    ? aweme.images
    : Array.isArray(aweme?.image_post_info?.images)
      ? aweme.image_post_info.images
      : [];

  const liveCount = rawImages.filter(
    (img) => Boolean(img?.video) || img?.clip_type === 2 || img?.clipType === 2,
  ).length;

  return {
    noteType: liveCount > 0 ? 'live_photo' : 'image',
    imageCount: rawImages.length,
    liveCount,
  };
}

export function isDouyinImageAweme(aweme) {
  if (!aweme || typeof aweme !== 'object') return false;
  const awemeType = Number(aweme.awemeType ?? aweme.aweme_type);
  const images = Array.isArray(aweme.images)
    ? aweme.images
    : Array.isArray(aweme.image_post_info?.images)
      ? aweme.image_post_info.images
      : [];

  if (awemeType === 68 || awemeType === 150) {
    return true;
  }

  if (images.length > 0) {
    const hasBitRates =
      (Array.isArray(aweme.video?.bitRateList) && aweme.video.bitRateList.length > 0) ||
      (Array.isArray(aweme.video?.bit_rate) && aweme.video.bit_rate.length > 0);
    if (!hasBitRates) return true;
  }

  return false;
}

function buildVariantsFromDomVideos(domVideos) {
  if (!Array.isArray(domVideos) || !domVideos.length) return [];

  const sorted = [...domVideos].sort((a, b) => (b.score || 0) - (a.score || 0));
  const target = sorted.find((v) => {
    const urls = dedupeUrlList([v.src, v.currentSrc, ...(v.sources || [])]);
    return urls.length > 0;
  });

  if (!target) return [];

  const urls = prioritizeDouyinUrls([target.src, target.currentSrc, ...(target.sources || [])]);
  const width = Number(target.videoWidth) || 0;
  const height = Number(target.videoHeight) || 0;
  const durationMs = Number(target.duration) > 0 ? Math.round(target.duration * 1000) : 0;
  const codec = normalizeCodec('h264');

  return [
    {
      id: `dy_dom_${width}x${height}`,
      kind: 'stream',
      url: urls[0],
      backupUrls: urls.slice(1),
      width,
      height,
      pixels: width * height,
      resolutionLabel: getResolutionLabel(width, height) || '当前播放',
      dimensionsLabel: width && height ? `${width}×${height}` : '',
      codec: codec.display,
      codecRaw: 'dom',
      codecTag: codec.tag,
      compatRank: codec.compatRank,
      compatibilityNote: codec.note,
      bitrate: 0,
      sizeBytes: 0,
      durationMs,
      fps: 0,
      ext: 'mp4',
      streamDesc: 'dom_video',
      recommended: true,
    },
  ];
}

export function parseDouyinVideoAweme(aweme, domVideos = []) {
  const video = aweme?.video;
  const durationMs = normalizeDouyinDurationMs(aweme, domVideos);
  const rawVariants = [];

  if (video && typeof video === 'object') {
    const bitRateList = Array.isArray(video.bitRateList)
      ? video.bitRateList
      : Array.isArray(video.bit_rate)
        ? video.bit_rate
        : [];

    bitRateList.forEach((item, index) => {
      const normalized = normalizeBitRateItem(item, video, durationMs, index);
      if (normalized) rawVariants.push(normalized);
    });

    // 若 bitRateList 为空或全是 dash，回退到顶层 playAddr / play_addr / playApi
    if (!rawVariants.length) {
      const playApiUrl = normalizeDouyinUrl(video.playApi || video.play_api);
      const fallbackSpecs = [
        { addr: video.playAddrH264 || video.play_addr_h264, codec: 'h264' },
        { addr: video.playAddr || video.play_addr, codec: 'h264' },
        {
          addr: video.playAddr265 || video.play_addr_265 || video.playAddrBytevc1 || video.play_addr_bytevc1,
          codec: 'h265',
        },
      ];

      for (const spec of fallbackSpecs) {
        if (!spec.addr) continue;
        const v = buildFallbackVariantFromPlayAddr(
          spec.addr,
          spec.codec,
          video,
          durationMs,
          playApiUrl ? [playApiUrl] : [],
        );
        if (v) rawVariants.push(v);
      }

      if (!rawVariants.length && playApiUrl) {
        const v = buildFallbackVariantFromPlayAddr(playApiUrl, 'h264', video, durationMs);
        if (v) rawVariants.push(v);
      }
    }
  }

  // 兜底：DOM <video> / <source> 直链
  if (!rawVariants.length) {
    rawVariants.push(...buildVariantsFromDomVideos(domVideos));
  }

  const unique = dedupeDouyinVariants(rawVariants);
  if (!unique.length) return [];

  const sorted = sortVariants(unique);
  const withRecommended = markRecommended(sorted);

  return [
    {
      id: String(aweme?.awemeId || aweme?.aweme_id || video?.vid || 'douyin_video_0'),
      kind: 'video',
      durationMs: withRecommended.find((v) => v.durationMs > 0)?.durationMs || durationMs,
      variants: withRecommended,
    },
  ];
}

function getAwemeId(aweme) {
  const raw = aweme?.awemeId ?? aweme?.aweme_id ?? aweme?.id;
  if (raw === null || raw === undefined) return '';
  const str = String(raw).trim();
  return str && str !== 'undefined' && str !== 'null' ? str : '';
}

function hasPlayableVideoInfo(aweme) {
  const v = aweme?.video;
  if (!v || typeof v !== 'object') return false;
  return Boolean(
    (Array.isArray(v.bitRateList) && v.bitRateList.length > 0) ||
    (Array.isArray(v.bit_rate) && v.bit_rate.length > 0) ||
    v.playAddr ||
    v.play_addr ||
    v.playAddrH264 ||
    v.play_addr_h264 ||
    v.playApi ||
    v.play_api,
  );
}

export function selectRawDouyinFromExtraction(extracted) {
  if (!extracted || typeof extracted !== 'object') {
    return { source: 'none', awemeId: null, aweme: null };
  }

  const urlAwemeId = extracted?.meta?.urlAwemeId ? String(extracted.meta.urlAwemeId) : null;
  const buckets = [
    { source: 'react_fiber', list: extracted.fiberCandidates },
    { source: 'render_data', list: extracted.renderDataCandidates },
    { source: 'router_data', list: extracted.routerDataCandidates },
    { source: 'window_state', list: extracted.stateCandidates },
  ];

  const allCandidates = [];
  for (const { source, list } of buckets) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const aweme = entry?.aweme || entry;
      if (!aweme || typeof aweme !== 'object') continue;
      const awemeId = getAwemeId(aweme);
      const score = Number(entry?.score) || 0;
      const hasMedia = hasPlayableVideoInfo(aweme) || isDouyinImageAweme(aweme);
      allCandidates.push({ source, awemeId, aweme, score, hasMedia });
    }
  }

  // 1. 若 URL 明确指定了 awemeId（/video/<id> 或 ?modal_id=<id>），优先精确匹配且带媒体信息的候选
  if (urlAwemeId) {
    const exactWithMedia = allCandidates
      .filter((c) => c.awemeId === urlAwemeId && c.hasMedia)
      .sort((a, b) => b.score - a.score);
    if (exactWithMedia.length) {
      return {
        source: exactWithMedia[0].source,
        awemeId: exactWithMedia[0].awemeId,
        aweme: exactWithMedia[0].aweme,
      };
    }

    const exactAny = allCandidates
      .filter((c) => c.awemeId === urlAwemeId)
      .sort((a, b) => b.score - a.score);
    if (exactAny.length) {
      return {
        source: exactAny[0].source,
        awemeId: exactAny[0].awemeId,
        aweme: exactAny[0].aweme,
      };
    }
  }

  // 2. 无明确 URL ID（例如推荐流首页），优先选择得分最高且带媒体信息的激活视频
  const rankedWithMedia = allCandidates
    .filter((c) => c.hasMedia)
    .sort((a, b) => b.score - a.score);
  if (rankedWithMedia.length) {
    return {
      source: rankedWithMedia[0].source,
      awemeId: rankedWithMedia[0].awemeId || urlAwemeId,
      aweme: rankedWithMedia[0].aweme,
    };
  }

  if (allCandidates.length) {
    const best = [...allCandidates].sort((a, b) => b.score - a.score)[0];
    return {
      source: best.source,
      awemeId: best.awemeId || urlAwemeId,
      aweme: best.aweme,
    };
  }

  return { source: 'none', awemeId: urlAwemeId, aweme: null };
}

export function parseDouyinExtractedPage(extracted) {
  const { source, awemeId, aweme } = selectRawDouyinFromExtraction(extracted);
  const domVideos = Array.isArray(extracted?.domVideos) ? extracted.domVideos : [];
  const domMeta = extracted?.domMeta || {};

  if (!aweme) {
    // 尝试纯 DOM <video>/<source> 兜底
    const domVariants = buildVariantsFromDomVideos(domVideos);
    if (domVariants.length) {
      const fallbackDesc = typeof domMeta.desc === 'string' ? domMeta.desc.trim() : '';
      const fallbackAuthor = typeof domMeta.author === 'string' ? domMeta.author.trim() : '';
      const pageTitle = typeof extracted?.meta?.title === 'string'
        ? extracted.meta.title.replace(/\s*[-–—|]\s*抖音.*$/, '').trim()
        : '';

      return {
        ok: true,
        reason: null,
        platform: 'douyin',
        source: 'dom_video',
        noteId: awemeId || extracted?.meta?.urlAwemeId || '',
        title: fallbackDesc ? '' : pageTitle,
        desc: fallbackDesc,
        author: fallbackAuthor,
        noteType: 'video',
        supported: true,
        meta: null,
        assets: [
          {
            id: awemeId || 'douyin_dom_video',
            kind: 'video',
            durationMs: domVariants[0].durationMs || 0,
            variants: domVariants,
          },
        ],
      };
    }

    return {
      ok: false,
      reason: 'NO_NOTE_DATA',
      platform: 'douyin',
      source,
      noteId: extracted?.meta?.urlAwemeId || null,
      title: '',
      desc: '',
      author: '',
      noteType: 'unknown',
      supported: false,
      assets: [],
      meta: null,
    };
  }

  const resolvedId = getAwemeId(aweme) || awemeId || extracted?.meta?.urlAwemeId || '';
  const rawTitle = aweme.previewTitle || aweme.preview_title || aweme.itemTitle || aweme.item_title || '';
  const rawDesc = aweme.desc || aweme.description || domMeta.desc || '';
  const rawAuthor =
    aweme.authorInfo?.nickname ||
    aweme.author?.nickname ||
    aweme.authorInfo?.uniqueId ||
    aweme.author?.unique_id ||
    domMeta.author ||
    '';

  if (isDouyinImageAweme(aweme)) {
    const info = inspectDouyinImageNote(aweme);
    return {
      ok: true,
      reason: 'UNSUPPORTED_TYPE',
      platform: 'douyin',
      source,
      noteId: resolvedId,
      title: typeof rawTitle === 'string' ? rawTitle.trim() : '',
      desc: typeof rawDesc === 'string' ? rawDesc.trim() : '',
      author: typeof rawAuthor === 'string' ? rawAuthor.trim() : '',
      noteType: info.noteType,
      supported: false,
      meta: info,
      assets: [],
    };
  }

  const assets = parseDouyinVideoAweme(aweme, domVideos);
  const base = {
    platform: 'douyin',
    source,
    noteId: resolvedId,
    title: typeof rawTitle === 'string' ? rawTitle.trim() : '',
    desc: typeof rawDesc === 'string' ? rawDesc.trim() : '',
    author: typeof rawAuthor === 'string' ? rawAuthor.trim() : '',
    noteType: 'video',
    supported: true,
    meta: null,
  };

  if (!assets.length) {
    return {
      ok: false,
      reason: 'NO_MEDIA_STREAMS',
      ...base,
      assets: [],
    };
  }

  return {
    ok: true,
    reason: null,
    ...base,
    assets,
  };
}
