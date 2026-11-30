import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PLATFORM_LABELS,
  detectPlatform,
  extractDouyinAwemeIdFromUrl,
  extractMediaIdFromUrl,
  extractNoteIdFromUrl,
  isSupportedDouyinUrl,
  isSupportedUrl,
  isSupportedXhsUrl,
} from '../shared/redparse/url.js';
import {
  buildDownloadFilename,
  pickBaseTitle,
  sanitizeFilenamePart,
} from '../shared/redparse/filename.js';
import { parseExtractedPage } from '../shared/redparse/parse.js';
import {
  normalizeDouyinDurationMs,
  normalizeDouyinUrl,
  prioritizeDouyinUrls,
} from '../shared/redparse/parsers/douyin.js';
import { extractXhsPageData } from '../shared/redparse/extract/xhs_extractor.js';
import { extractDouyinPageData } from '../shared/redparse/extract/douyin_extractor.js';
import { API_ENDPOINTS, MSG } from '../shared/protocol.js';
import { classifyTabContext } from '../background/service_worker.js';
import {
  SOCIAL_VIDEO_ROLE_OPTIONS,
  applySocialVideoParsed,
  buildSocialVideoImportPayload,
  createSocialVideoState,
  renderSocialVideoCard,
  selectSocialVideoVariant,
} from '../sidepanel/sidepanel.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXT_ROOT = path.resolve(__dirname, '..');

function installDomShim() {
  class FakeNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.childNodes = [];
      this.parentNode = null;
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n === null || n === undefined) continue;
        const child = n instanceof FakeNode ? n : new FakeTextNode(String(n));
        child.parentNode = this;
        this.childNodes.push(child);
      }
    }
    appendChild(child) {
      this.append(child);
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    get textContent() {
      return this.childNodes.map((c) => c.textContent).join('');
    }
    set textContent(val) {
      this.childNodes = [];
      if (val !== undefined && val !== null && val !== '') {
        this.append(new FakeTextNode(String(val)));
      }
    }
  }

  class FakeTextNode extends FakeNode {
    constructor(text) {
      super(3);
      this._text = String(text);
    }
    get textContent() {
      return this._text;
    }
    set textContent(val) {
      this._text = String(val);
    }
  }

  class FakeElement extends FakeNode {
    constructor(tagName) {
      super(1);
      this.tagName = String(tagName).toUpperCase();
      this.attributes = new Map();
      this.dataset = {};
      this.style = {};
      this.listeners = new Map();
      this.className = '';
      this.checked = false;
      this.disabled = false;
      this.selected = false;
      this.value = '';
    }
    set innerHTML(_v) {
      throw new Error('TEST GUARD: 严禁使用 innerHTML');
    }
    setAttribute(k, v) {
      const strVal = String(v);
      if (k === 'class') this.className = strVal;
      if (k === 'value') this.value = strVal;
      this.attributes.set(k, strVal);
    }
    getAttribute(k) {
      if (k === 'class') return this.className;
      return this.attributes.get(k) ?? null;
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    dispatchEvent(evt) {
      const list = this.listeners.get(evt.type) || [];
      for (const fn of list) fn({ ...evt, target: this });
      return true;
    }
    click() {
      if (!this.disabled) this.dispatchEvent({ type: 'click' });
    }
    findAll(predicate, out = []) {
      if (predicate(this)) out.push(this);
      for (const child of this.childNodes) {
        if (child instanceof FakeElement) child.findAll(predicate, out);
      }
      return out;
    }
  }

  const docEl = new FakeElement('html');
  const bodyEl = new FakeElement('body');
  docEl.append(bodyEl);

  const fakeDocument = {
    documentElement: docEl,
    body: bodyEl,
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeTextNode(text),
  };

  const prev = {
    document: globalThis.document,
    Node: globalThis.Node,
  };
  globalThis.document = fakeDocument;
  globalThis.Node = FakeNode;

  return {
    restore() {
      globalThis.document = prev.document;
      globalThis.Node = prev.Node;
    },
  };
}

// =========================================================================
// 1. 平台识别与 ID 提取 + Service Worker classifyTabContext
// =========================================================================

test('redparse/url: detects xiaohongshu / rednote / douyin / iesdouyin and extracts media IDs', () => {
  assert.equal(PLATFORM_LABELS.xiaohongshu, '小红书');
  assert.equal(PLATFORM_LABELS.douyin, '抖音');

  // 小红书
  const xhsExplore = 'https://www.xiaohongshu.com/explore/66f0123456789abcdef01234?xsec_token=abc';
  const xhsDiscovery = 'https://www.xiaohongshu.com/discovery/item/66f0987654321abcdef09876';
  const xhsRednote = 'https://www.rednote.com/explore/6700abcd1234ef567890abcd';
  assert.equal(detectPlatform(xhsExplore), 'xiaohongshu');
  assert.equal(isSupportedXhsUrl(xhsRednote), true);
  assert.equal(isSupportedUrl(xhsDiscovery), true);
  assert.equal(extractNoteIdFromUrl(xhsExplore), '66f0123456789abcdef01234');
  assert.equal(extractNoteIdFromUrl(xhsDiscovery), '66f0987654321abcdef09876');
  assert.equal(extractMediaIdFromUrl(xhsRednote), '6700abcd1234ef567890abcd');

  // 抖音
  const dyVideo = 'https://www.douyin.com/video/7412345678901234567';
  const dyModal = 'https://www.douyin.com/discover?modal_id=7499999888877776666';
  const dyShare = 'https://www.iesdouyin.com/share/video/7400112233445566778/?region=CN';
  assert.equal(detectPlatform(dyVideo), 'douyin');
  assert.equal(isSupportedDouyinUrl(dyModal), true);
  assert.equal(isSupportedDouyinUrl(dyShare), true);
  assert.equal(extractDouyinAwemeIdFromUrl(dyVideo), '7412345678901234567');
  assert.equal(extractDouyinAwemeIdFromUrl(dyModal), '7499999888877776666');
  assert.equal(extractMediaIdFromUrl(dyShare), '7400112233445566778');

  // 非受支持域名与协议
  assert.equal(detectPlatform('https://detail.tmall.com/item.htm?id=123456789'), null);
  assert.equal(detectPlatform('chrome://extensions'), null);
  assert.equal(detectPlatform('https://evilxiaohongshu.com/explore/123'), null);
  assert.equal(extractMediaIdFromUrl('https://example.com/video/123'), null);
});

test('service_worker: classifyTabContext classifies social_video without affecting ecommerce tabs', () => {
  const xhsCtx = classifyTabContext({
    id: 11,
    url: 'https://www.xiaohongshu.com/explore/66aabbccdd11223344556677',
    title: '小红书视频',
  });
  assert.equal(xhsCtx.kind, 'social_video');
  assert.equal(xhsCtx.platform, 'xiaohongshu');
  assert.equal(xhsCtx.mediaId, '66aabbccdd11223344556677');

  const dyCtx = classifyTabContext({
    id: 12,
    url: 'https://www.douyin.com/user/MS4wLjAB?modal_id=7455667788990011223',
    title: '抖音视频',
  });
  assert.equal(dyCtx.kind, 'social_video');
  assert.equal(dyCtx.platform, 'douyin');
  assert.equal(dyCtx.mediaId, '7455667788990011223');

  const tbCtx = classifyTabContext({
    id: 13,
    url: 'https://detail.tmall.com/item.htm?id=789123456789',
    title: '天猫商品',
  });
  assert.equal(tbCtx.kind, 'tb_item');
  assert.equal(tbCtx.platform, 'tb');
  assert.equal(tbCtx.itemId, '789123456789');
});

// =========================================================================
// 2. 小红书多编码视频流解析、H.264 推荐排序、originVideoKey 与图文/实况识别
// =========================================================================

test('redparse/xhs: parses multi-codec streams, recommends highest H.264, and appends originVideoKey', () => {
  const extracted = {
    meta: { platform: 'xiaohongshu', urlNoteId: 'note_xhs_001' },
    pinia: {
      exists: true,
      matchedId: 'note_xhs_001',
      matchedEntry: {
        note: {
          noteId: 'note_xhs_001',
          type: 'video',
          title: '实测不锈钢精密量尺开箱',
          desc: '细节展示',
          user: { nickname: '工具测评君' },
          video: {
            capa: { duration: 35 },
            consumer: { originVideoKey: '/spectrum/origin_raw_001.mp4' },
            media: {
              videoId: 'vid_001',
              stream: {
                h265: [
                  {
                    masterUrl: 'https://sns-video-qc.xhscdn.com/stream/1080_h265.mp4?sign=1',
                    backupUrls: ['https://sns-video-bd.xhscdn.com/stream/1080_h265.mp4?sign=1'],
                    width: 1080,
                    height: 1920,
                    avgBitrate: 3_200_000,
                    size: 14_000_000,
                    duration: 35_000,
                    fps: 30,
                    streamType: 259,
                  },
                ],
                h264: [
                  {
                    masterUrl: 'https://sns-video-qc.xhscdn.com/stream/720_h264.mp4?sign=2',
                    width: 720,
                    height: 1280,
                    avgBitrate: 1_500_000,
                    size: 6_500_000,
                    duration: 35_000,
                    fps: 30,
                    streamType: 112,
                  },
                  {
                    masterUrl: 'https://sns-video-qc.xhscdn.com/stream/1080_h264.mp4?sign=3',
                    backupUrls: ['https://sns-video-bd.xhscdn.com/stream/1080_h264.mp4?sign=3'],
                    width: 1080,
                    height: 1920,
                    avgBitrate: 4_500_000,
                    size: 19_000_000,
                    duration: 35_000,
                    fps: 60,
                    streamType: 115,
                  },
                ],
                av1: [
                  {
                    masterUrl: 'https://sns-video-qc.xhscdn.com/stream/1080_av1.mp4?sign=4',
                    width: 1080,
                    height: 1920,
                    avgBitrate: 2_200_000,
                    size: 9_800_000,
                    duration: 35_000,
                    fps: 30,
                    streamType: 301,
                  },
                ],
              },
            },
          },
        },
      },
    },
    initialState: { exists: false },
  };

  const parsed = parseExtractedPage(extracted);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.platform, 'xiaohongshu');
  assert.equal(parsed.source, 'pinia');
  assert.equal(parsed.supported, true);
  assert.equal(parsed.author, '工具测评君');
  assert.equal(parsed.assets.length, 1);

  const variants = parsed.assets[0].variants;
  assert.equal(variants.length, 5); // 1080 H264, 1080 H265, 1080 AV1, 720 H264, origin
  assert.equal(variants[0].codecTag, 'H264');
  assert.equal(variants[0].resolutionLabel, '1080p');
  assert.equal(variants[0].recommended, true);
  assert.equal(variants.filter((v) => v.recommended).length, 1);

  const origin = variants.find((v) => v.kind === 'origin');
  assert.ok(origin);
  assert.equal(origin.url, 'https://sns-video-bd.xhscdn.com/spectrum/origin_raw_001.mp4');
  assert.equal(origin.resolutionLabel, '原画');
});

test('redparse/xhs: detects image and live_photo notes gracefully with counts', () => {
  const imageExtracted = {
    meta: { platform: 'xiaohongshu', urlNoteId: 'img_001' },
    initialState: {
      exists: true,
      matchedId: 'img_001',
      matchedEntry: {
        note: {
          noteId: 'img_001',
          type: 'normal',
          title: '纯图文笔记',
          imageList: [{ url: 'https://a.jpg' }, { url: 'https://b.jpg' }, { url: 'https://c.jpg' }],
        },
      },
    },
  };
  const imgParsed = parseExtractedPage(imageExtracted);
  assert.equal(imgParsed.ok, true);
  assert.equal(imgParsed.supported, false);
  assert.equal(imgParsed.noteType, 'image');
  assert.equal(imgParsed.meta.imageCount, 3);
  assert.equal(imgParsed.meta.liveCount, 0);

  const liveExtracted = {
    meta: { platform: 'xiaohongshu', urlNoteId: 'live_001' },
    initialState: {
      exists: true,
      matchedId: 'live_001',
      matchedEntry: {
        note: {
          noteId: 'live_001',
          type: 'normal',
          title: '实况图笔记',
          imageList: [{ url: 'https://a.jpg', livePhoto: true }, { url: 'https://b.jpg', livePhoto: false }],
        },
      },
    },
  };
  const liveParsed = parseExtractedPage(liveExtracted);
  assert.equal(liveParsed.ok, true);
  assert.equal(liveParsed.supported, false);
  assert.equal(liveParsed.noteType, 'live_photo');
  assert.equal(liveParsed.meta.imageCount, 2);
  assert.equal(liveParsed.meta.liveCount, 1);
});

// =========================================================================
// 3. 抖音 bitRateList、/playwm/ 去水印、CDN 优先级、时长归一化与 DOM 兜底
// =========================================================================

test('redparse/douyin: strips /playwm/, prioritizes direct CDN over /aweme/v1/play, filters m3u8/dash', () => {
  assert.equal(
    normalizeDouyinUrl('//aweme.snssdk.com/aweme/v1/playwm/?video_id=abc'),
    'https://aweme.snssdk.com/aweme/v1/play/?video_id=abc',
  );
  assert.equal(normalizeDouyinUrl('https://v26-web.douyinvod.com/test/master.m3u8?x=1'), '');
  assert.equal(normalizeDouyinUrl('blob:https://www.douyin.com/1234'), '');

  const ordered = prioritizeDouyinUrls([
    'https://www.douyin.com/aweme/v1/play/?video_id=123',
    'https://v26-web.douyinvod.com/direct/video.mp4?a=1',
    'https://other-mirror.example.com/v.mp4',
  ]);
  assert.equal(ordered[0], 'https://v26-web.douyinvod.com/direct/video.mp4?a=1');
  assert.equal(ordered[ordered.length - 1], 'https://www.douyin.com/aweme/v1/play/?video_id=123');
});

test('redparse/douyin: normalizes duration from seconds / milliseconds / microseconds and parses bitRateList', () => {
  // 秒 -> ms
  assert.equal(
    normalizeDouyinDurationMs({ duration: 18 }, [{ duration: 18.2, score: 100 }]),
    18000,
  );
  // 毫秒 -> ms
  assert.equal(
    normalizeDouyinDurationMs({ duration: 18200 }, [{ duration: 18.2, score: 100 }]),
    18200,
  );
  // 微秒 -> ms
  assert.equal(
    normalizeDouyinDurationMs({ duration: 18_200_000 }, [{ duration: 18.2, score: 100 }]),
    18200,
  );
  // 无 DOM 参考时根据微秒量级归一化
  assert.equal(normalizeDouyinDurationMs({ duration: 12_500_000 }, []), 12500);

  const extracted = {
    meta: { platform: 'douyin', urlAwemeId: '7412345678901234567' },
    fiberCandidates: [
      {
        score: 120,
        aweme: {
          awemeId: '7412345678901234567',
          desc: '全自动研磨机实战演示 #好物分享',
          duration: 24500,
          authorInfo: { nickname: '五金工厂店' },
          video: {
            width: 1080,
            height: 1920,
            bitRateList: [
              {
                gearName: 'dash_1080',
                format: 'dash',
                playAddr: { urlList: ['https://v26-web.douyinvod.com/dash.mpd'] },
              },
              {
                gearName: 'adapt_1080_h265',
                isH265: 1,
                width: 1080,
                height: 1920,
                bitRate: 2_800_000,
                dataSize: 8_500_000,
                FPS: 30,
                playAddr: {
                  urlList: [
                    'https://www.douyin.com/aweme/v1/playwm/?video_id=h265',
                    'https://v26-web.douyinvod.com/1080_h265.mp4',
                  ],
                },
              },
              {
                gearName: 'normal_1080_0',
                isH265: 0,
                width: 1080,
                height: 1920,
                bitRate: 3_600_000,
                dataSize: 11_000_000,
                FPS: 60,
                playAddr: {
                  urlList: [
                    'https://www.douyin.com/aweme/v1/playwm/?video_id=h264',
                    'https://v3-web.douyinvod.com/1080_h264.mp4',
                  ],
                },
              },
            ],
          },
        },
      },
    ],
    domVideos: [{ duration: 24.5, score: 150 }],
  };

  const parsed = parseExtractedPage(extracted);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.platform, 'douyin');
  assert.equal(parsed.source, 'react_fiber');
  assert.equal(parsed.author, '五金工厂店');
  assert.equal(parsed.assets[0].durationMs, 24500);

  const variants = parsed.assets[0].variants;
  assert.equal(variants.length, 2); // dash 已被过滤
  assert.equal(variants[0].codecTag, 'H264');
  assert.equal(variants[0].recommended, true);
  assert.equal(variants[0].url, 'https://v3-web.douyinvod.com/1080_h264.mp4');
  assert.equal(variants[0].backupUrls[0], 'https://www.douyin.com/aweme/v1/play/?video_id=h264');
  assert.equal(variants[1].codecTag, 'H265');
});

test('redparse/douyin: falls back to DOM <video> when no structured aweme candidate exists', () => {
  const extracted = {
    meta: { platform: 'douyin', urlAwemeId: '7499000111222333444', title: '精彩演示 - 抖音' },
    fiberCandidates: [],
    renderDataCandidates: [],
    routerDataCandidates: [],
    stateCandidates: [],
    domVideos: [
      {
        src: '//v26-web.douyinvod.com/fallback_play.mp4',
        currentSrc: '',
        sources: ['https://www.douyin.com/aweme/v1/playwm/?video_id=dom1'],
        videoWidth: 720,
        videoHeight: 1280,
        duration: 15.2,
        score: 140,
      },
    ],
    domMeta: { desc: '车间实拍视频', author: '老王五金' },
  };

  const parsed = parseExtractedPage(extracted);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.source, 'dom_video');
  assert.equal(parsed.desc, '车间实拍视频');
  assert.equal(parsed.author, '老王五金');
  assert.equal(parsed.assets[0].variants[0].url, 'https://v26-web.douyinvod.com/fallback_play.mp4');
  assert.equal(
    parsed.assets[0].variants[0].backupUrls[0],
    'https://www.douyin.com/aweme/v1/play/?video_id=dom1',
  );
  assert.equal(parsed.assets[0].durationMs, 15200);
});

// =========================================================================
// 4. 安全文件名生成与非法字符过滤
// =========================================================================

test('redparse/filename: sanitizes illegal chars, preserves unicode codepoints, and builds safe filenames', () => {
  assert.equal(sanitizeFilenamePart('..测试:/\\*?"<>|标题\n换行..'), '测试 标题 换行');
  // 按码点截断不破坏 emoji 代理对
  const emojiStr = '🔥'.repeat(70);
  const cut = sanitizeFilenamePart(emojiStr, 10);
  assert.equal(Array.from(cut).length, 10);
  assert.equal(cut, '🔥'.repeat(10));

  assert.equal(
    buildDownloadFilename(
      { title: '精密尺/实测:2026', platform: 'xiaohongshu' },
      { resolutionLabel: '1080p', codecTag: 'H264', ext: 'mp4' },
    ),
    '精密尺 实测 2026_1080p_H264.mp4',
  );

  assert.equal(
    pickBaseTitle({ title: '', desc: '', author: '达人A', noteId: '1234567890', platform: 'douyin' }),
    '达人A_12345678',
  );
  assert.equal(
    pickBaseTitle({ title: '', desc: '', author: '', noteId: '', platform: 'douyin' }),
    'douyin_video',
  );
});

// =========================================================================
// 5. 静态安全审计 + manifest.json + protocol.js + extractor 自包含校验
// =========================================================================

test('security & manifest audit: zero innerHTML, valid manifest with XHS/Douyin hosts, protocol & self-contained extractors', () => {
  const redparseDir = path.join(EXT_ROOT, 'shared', 'redparse');
  const filesToScan = [path.join(EXT_ROOT, 'sidepanel', 'sidepanel.js')];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) filesToScan.push(full);
    }
  }
  walk(redparseDir);

  assert.ok(filesToScan.length >= 9);
  for (const file of filesToScan) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(
      /\.innerHTML\b|outerHTML\b|insertAdjacentHTML\b/.test(content),
      false,
      `禁止在 ${path.relative(EXT_ROOT, file)} 中使用 innerHTML`,
    );
  }

  // manifest.json 校验
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  const hosts = manifest.host_permissions || [];
  for (const requiredHost of [
    'https://*.xiaohongshu.com/*',
    'https://*.rednote.com/*',
    'https://*.douyin.com/*',
    'https://*.iesdouyin.com/*',
    'https://detail.tmall.com/*',
    'https://mms.pinduoduo.com/*',
  ]) {
    assert.ok(hosts.includes(requiredHost), `manifest.json 缺少 host_permission: ${requiredHost}`);
  }

  // protocol.js 契约校验
  assert.equal(API_ENDPOINTS.mediaImportVideo, '/api/ext/v1/media/import-video');
  assert.equal(MSG.SOCIAL_VIDEO_INSPECT, 'ext.social.video.inspect');
  assert.equal(MSG.SOCIAL_VIDEO_IMPORT, 'ext.social.video.import');

  // extractor 可序列化并在独立 Function 中解析（无外部 import 依赖）
  assert.equal(typeof extractXhsPageData, 'function');
  assert.equal(typeof extractDouyinPageData, 'function');
  assert.doesNotThrow(() => new Function(`return (${extractXhsPageData.toString()});`)());
  assert.doesNotThrow(() => new Function(`return (${extractDouyinPageData.toString()});`)());
});

// =========================================================================
// 6. Side Panel 视频解析入库面板交互与状态渲染测试（零 innerHTML）
// =========================================================================

test('sidepanel: renders social video card, selects variant, switches existing/new folder, defaults role=backup', () => {
  const shim = installDomShim();
  try {
    const sampleProducts = [
      { core_id: 'core_001', title: '示例品牌不锈钢精密直尺', specific_model: 'RH-M12', source_shop_name: '示例旗舰店' },
      { core_id: 'core_002', title: '全自动咖啡研磨机', specific_model: 'CF-200', source_shop_name: '咖啡工坊' },
    ];

    const parsed = {
      ok: true,
      supported: true,
      platform: 'douyin',
      noteId: '7412345678901234567',
      title: '示例品牌直尺实测视频',
      desc: '精度测试',
      author: '工具评测室',
      noteType: 'video',
      assets: [
        {
          id: '7412345678901234567',
          kind: 'video',
          durationMs: 28000,
          variants: [
            {
              id: 'v_1080_h264',
              url: 'https://v26-web.douyinvod.com/1080_h264.mp4',
              backupUrls: ['https://www.douyin.com/aweme/v1/play/?id=1'],
              resolutionLabel: '1080p',
              dimensionsLabel: '1080×1920',
              codec: 'H.264',
              codecTag: 'H264',
              compatRank: 1,
              compatibilityNote: '兼容性最好',
              bitrate: 3_500_000,
              sizeBytes: 12_500_000,
              fps: 60,
              ext: 'mp4',
              recommended: true,
            },
            {
              id: 'v_1080_h265',
              url: 'https://v26-web.douyinvod.com/1080_h265.mp4',
              backupUrls: [],
              resolutionLabel: '1080p',
              dimensionsLabel: '1080×1920',
              codec: 'H.265',
              codecTag: 'H265',
              compatRank: 2,
              compatibilityNote: '体积更小，部分旧设备/软件可能不兼容',
              bitrate: 2_100_000,
              sizeBytes: 7_500_000,
              fps: 30,
              ext: 'mp4',
              recommended: false,
            },
          ],
        },
      ],
    };

    const socialState = createSocialVideoState();
    assert.equal(socialState.role, 'backup');
    assert.equal(SOCIAL_VIDEO_ROLE_OPTIONS[0].value, 'backup');

    applySocialVideoParsed(socialState, {
      tabId: 88,
      pageUrl: 'https://www.douyin.com/video/7412345678901234567',
      parsed,
      products: sampleProducts,
    });

    assert.equal(socialState.selectedVariantId, 'v_1080_h264');
    assert.equal(socialState.filename, '示例品牌直尺实测视频_1080p_H264.mp4');
    assert.equal(socialState.targetMode, 'existing');
    assert.equal(socialState.targetCoreId, 'core_001');
    assert.equal(socialState.role, 'backup');

    let openedHash = '';
    const renderView = () =>
      renderSocialVideoCard({
        tabContext: { kind: 'social_video', platform: 'douyin', tabId: 88 },
        socialState,
        products: sampleProducts,
        connected: true,
        onSelectVariant: (id) => selectSocialVideoVariant(socialState, id),
        onFilenameInput: (v) => {
          socialState.filename = v;
          socialState.userEditedFilename = true;
        },
        onTargetModeChange: (m) => {
          socialState.targetMode = m;
        },
        onProductFilterInput: (q) => {
          socialState.productFilter = q;
        },
        onTargetCoreChange: (cid) => {
          socialState.targetCoreId = cid;
        },
        onNewProductChange: (field, v) => {
          socialState[field] = v;
        },
        onRoleChange: (r) => {
          socialState.role = r;
        },
        onOpenProduct: (h) => {
          openedHash = h;
        },
      });

    let card = renderView();
    assert.match(card.textContent, /抖音/);
    assert.match(card.textContent, /示例品牌直尺实测视频/);
    assert.match(card.textContent, /推荐 · 兼容性最好/);
    assert.match(card.textContent, /解析并存入留档区/);

    // 切换版本 -> 自动更新建议文件名
    const radios = card.findAll((el) => el.tagName === 'INPUT' && el.getAttribute('type') === 'radio');
    assert.equal(radios.length, 2);
    assert.equal(radios[0].checked, true);
    radios[1].dispatchEvent({ type: 'change' });
    assert.equal(socialState.selectedVariantId, 'v_1080_h265');
    assert.equal(socialState.filename, '示例品牌直尺实测视频_1080p_H265.mp4');

    // 手动编辑文件名后，再切回版本不应覆盖手动文件名
    const filenameInput = card.findAll((el) => el.className.includes('sp-social-filename-input'))[0];
    filenameInput.value = '自定义主图视频名.mp4';
    filenameInput.dispatchEvent({ type: 'input' });
    radios[0].dispatchEvent({ type: 'change' });
    assert.equal(socialState.filename, '自定义主图视频名.mp4');

    // 关键词筛选已有产品文件夹
    const filterInput = card.findAll((el) => el.className.includes('sp-social-filter-input'))[0];
    const prodSelect = card.findAll((el) => el.className.includes('sp-social-product-select'))[0];
    filterInput.value = '咖啡';
    filterInput.dispatchEvent({ type: 'input' });
    const filteredOpts = prodSelect.findAll((el) => el.tagName === 'OPTION');
    assert.equal(filteredOpts.length, 1);
    assert.equal(filteredOpts[0].value, 'core_002');
    assert.equal(socialState.targetCoreId, 'core_002');

    // 校验已有文件夹模式的导入载荷
    const existingBuilt = buildSocialVideoImportPayload(socialState);
    assert.equal(existingBuilt.error, undefined);
    assert.equal(existingBuilt.payload.target_core_id, 'core_002');
    assert.equal(existingBuilt.payload.role, 'backup');
    assert.equal(existingBuilt.payload.platform, 'douyin');
    assert.equal(existingBuilt.payload.tabId, 88);
    assert.deepEqual(existingBuilt.payload.urls, [
      'https://v26-web.douyinvod.com/1080_h264.mp4',
      'https://www.douyin.com/aweme/v1/play/?id=1',
    ]);

    // 切换到「新建产品文件夹并存入」并切换分区为 video
    const newTabBtn = card.findAll((el) => el.dataset?.targetMode === 'new')[0];
    newTabBtn.click();
    assert.equal(socialState.targetMode, 'new');

    const roleSelect = card.findAll((el) => el.className.includes('sp-social-role-select'))[0];
    roleSelect.value = 'video';
    roleSelect.dispatchEvent({ type: 'change' });
    assert.equal(socialState.role, 'video');

    card = renderView();
    assert.match(card.textContent, /解析并存入主图视频/);

    const newModelInput = card.findAll((el) => el.className.includes('sp-social-new-model'))[0];
    newModelInput.value = 'RH-M15';
    newModelInput.dispatchEvent({ type: 'input' });
    const newShopInput = card.findAll((el) => el.className.includes('sp-social-new-shop'))[0];
    newShopInput.value = '新品测试店';
    newShopInput.dispatchEvent({ type: 'input' });

    const newBuilt = buildSocialVideoImportPayload(socialState);
    assert.equal(newBuilt.error, undefined);
    assert.equal(newBuilt.payload.target_core_id, undefined);
    assert.deepEqual(newBuilt.payload.new_product, {
      title: '示例品牌直尺实测视频',
      specific_model: 'RH-M15',
      source_shop_name: '新品测试店',
    });
    assert.equal(newBuilt.payload.role, 'video');

    // 导入成功状态 -> 渲染「打开产品文件夹」按钮并跳转 #product/<core_id>/dam
    socialState.importResult = {
      core_id: 'core_new_99',
      created_product: true,
      fallback: 'page',
      role: 'backup',
    };
    card = renderView();
    assert.match(card.textContent, /已新建产品文件夹/);
    assert.match(card.textContent, /经页面通道拉取/);
    const openBtn = card.findAll((el) => el.className.includes('sp-social-open-folder-btn'))[0];
    assert.ok(openBtn);
    openBtn.click();
    assert.equal(openedHash, '#product/core_new_99/dam');

    // 图文/实况图状态渲染校验
    const imageCard = renderSocialVideoCard({
      tabContext: { kind: 'social_video', platform: 'xiaohongshu', tabId: 90 },
      socialState: createSocialVideoState({
        platform: 'xiaohongshu',
        parsed: {
          ok: true,
          supported: false,
          platform: 'xiaohongshu',
          noteType: 'live_photo',
          meta: { imageCount: 4, liveCount: 2 },
          assets: [],
        },
      }),
      products: sampleProducts,
      connected: true,
    });
    assert.match(imageCard.textContent, /小红书/);
    assert.match(imageCard.textContent, /共 4 张图片（含 2 张实况图）/);
  } finally {
    shim.restore();
  }
});
