const PLATFORM_HOSTS = {
  xiaohongshu: ['xiaohongshu.com', 'rednote.com'],
  douyin: ['douyin.com', 'iesdouyin.com'],
};

export const PLATFORM_LABELS = {
  xiaohongshu: '小红书',
  douyin: '抖音',
};

const NOTE_ID_PATTERNS = [
  /\/explore\/([a-zA-Z0-9]+)/,
  /\/discovery\/item\/([a-zA-Z0-9]+)/,
  /\/user\/profile\/[^/]+\/([a-zA-Z0-9]+)/,
  /\/notes?\/([a-zA-Z0-9]+)/,
];

const DOUYIN_AWEME_ID_PATTERNS = [
  /\/video\/(\d+)/,
  /\/note\/(\d+)/,
  /\/slides\/(\d+)/,
  /\/share\/video\/(\d+)/,
  /\/share\/note\/(\d+)/,
];

function hostMatchesDomain(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

export function detectPlatform(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const { hostname, protocol } = new URL(rawUrl);
    if (protocol !== 'http:' && protocol !== 'https:') return null;
    const host = hostname.toLowerCase();
    for (const [platform, hosts] of Object.entries(PLATFORM_HOSTS)) {
      if (hosts.some((domain) => hostMatchesDomain(host, domain))) {
        return platform;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function isSupportedUrl(rawUrl) {
  return detectPlatform(rawUrl) !== null;
}

export function isSupportedXhsUrl(rawUrl) {
  return detectPlatform(rawUrl) === 'xiaohongshu';
}

export function isSupportedDouyinUrl(rawUrl) {
  return detectPlatform(rawUrl) === 'douyin';
}

export function extractNoteIdFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const { pathname } = new URL(rawUrl);
    return extractNoteIdFromPathname(pathname);
  } catch {
    return extractNoteIdFromPathname(rawUrl);
  }
}

export function extractNoteIdFromPathname(pathname) {
  if (!pathname || typeof pathname !== 'string') return null;
  for (const re of NOTE_ID_PATTERNS) {
    const match = pathname.match(re);
    if (match && match[1] && match[1] !== 'undefined') {
      return match[1];
    }
  }
  return null;
}

export function extractDouyinAwemeIdFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl);
    const modalId = parsed.searchParams.get('modal_id');
    if (modalId && /^\d+$/.test(modalId)) {
      return modalId;
    }
    const vid = parsed.searchParams.get('vid');
    if (vid && /^\d+$/.test(vid)) {
      return vid;
    }
    return extractDouyinAwemeIdFromPathname(parsed.pathname);
  } catch {
    return extractDouyinAwemeIdFromPathname(rawUrl);
  }
}

export function extractDouyinAwemeIdFromPathname(pathname) {
  if (!pathname || typeof pathname !== 'string') return null;
  for (const re of DOUYIN_AWEME_ID_PATTERNS) {
    const match = pathname.match(re);
    if (match && match[1]) {
      return match[1];
    }
  }
  return null;
}

export function extractMediaIdFromUrl(rawUrl) {
  const platform = detectPlatform(rawUrl);
  if (platform === 'douyin') return extractDouyinAwemeIdFromUrl(rawUrl);
  if (platform === 'xiaohongshu') return extractNoteIdFromUrl(rawUrl);
  return null;
}

export function isValidNoteId(id) {
  return typeof id === 'string' && id.trim().length > 0 && id !== 'undefined' && id !== 'null';
}
