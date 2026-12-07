/**
 * 淘宝图片空间与视频空间双仓隔离、独立目录指针、分仓就绪度与跳转路由单元测试。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PLATFORM_URLS } from '../shared/protocol.js';
import {
  TB_VIDEO_FOLDER_MAX_LEN,
  indexMappingsBySha,
  isVideoAssetItem,
  normalizePack,
  normalizeTbVideoFolder,
  suggestTbVideoFolder,
} from '../content/publish/adapters/base_adapter.js';
import { createTbAdapter } from '../content/publish/adapters/tb_adapter.js';
import {
  buildReadinessBadgeSpec,
  computeMaterialReadiness,
  getPublishActionStates,
  renderReadinessPill,
  resolvePublishReadiness,
} from '../content/publish/publish_readiness.js';
import { findChangeShortLabel } from '../shared/platform_sync_notice.js';
import { classifyTabContext } from '../background/service_worker.js';
import { RiskGate } from '../shared/risk_gate.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('protocol & tab classifier distinguish Taobao image space and video space', () => {
  assert.equal(PLATFORM_URLS.tb.materialSpace, 'https://sucai.wangpu.taobao.com/');
  assert.equal(PLATFORM_URLS.tb.videoSpace, 'https://qn.taobao.com/home.htm/sucai-video/home');

  const imgCtx = classifyTabContext({ id: 1, url: 'https://sucai.wangpu.taobao.com/#/?_k=1' });
  assert.equal(imgCtx.kind, 'material_space');
  assert.equal(imgCtx.platform, 'tb');
  assert.equal(imgCtx.mediaScope, 'image');

  const qnImgCtx = classifyTabContext({ id: 2, url: 'https://qn.taobao.com/home.htm/material/index' });
  assert.equal(qnImgCtx.mediaScope, 'image');

  const vidCtx = classifyTabContext({ id: 3, url: 'https://qn.taobao.com/home.htm/sucai-video/home' });
  assert.equal(vidCtx.kind, 'material_space');
  assert.equal(vidCtx.platform, 'tb');
  assert.equal(vidCtx.mediaScope, 'video');
});

test('normalizeTbVideoFolder, suggestTbVideoFolder, normalizePack, and indexMappingsBySha', () => {
  assert.equal(normalizeTbVideoFolder('犀牛漫步 > BCT0208'), 'BCT0208');
  assert.equal(normalizeTbVideoFolder('犀牛漫步 > 未分组'), '');
  assert.equal(normalizeTbVideoFolder('回收站'), '');
  assert.equal(normalizeTbVideoFolder('全部视频'), '');

  assert.equal(suggestTbVideoFolder('犀牛漫步 > BCT0208'), 'BCT0208');
  assert.equal(suggestTbVideoFolder('犀牛漫步 > BCT0208 > v2'), 'BCT0208');
  assert.equal(suggestTbVideoFolder('BCT0208_tb_12345', 'BCT0208'), 'BCT0208');
  assert.equal(suggestTbVideoFolder(`品牌 > ${'长'.repeat(40)}`).length, TB_VIDEO_FOLDER_MAX_LEN);

  assert.equal(isVideoAssetItem({ role: 'supplement', filename: 'clip.flv' }), true);
  assert.equal(isVideoAssetItem({ role: 'supplement', filename: 'stream.ts' }), true);

  const unsetPack = normalizePack({
    data: {
      pack: { core_id: 'tb_1', model_code: 'BCT0208', folder_name: '犀牛漫步 > BCT0208' },
      draft: { draft: {} },
    },
  });
  assert.equal(unsetPack.folderName, '犀牛漫步 > BCT0208');
  assert.equal(unsetPack.videoFolderName, '');

  const setPack = normalizePack({
    data: {
      pack: { core_id: 'tb_1', model_code: 'BCT0208', folder_name: '犀牛漫步 > BCT0208' },
      draft: { draft: { video_folder_name: '品牌 > 骑行包视频' } },
    },
  });
  assert.equal(setPack.videoFolderName, '骑行包视频');

  // 草稿显式清空 video_folder_name='' 时不得回退旧 pack.video_folder_name
  const clearedPack = normalizePack({
    data: {
      pack: { core_id: 'tb_1', model_code: 'BCT0208', folder_name: '犀牛漫步 > BCT0208', video_folder_name: '旧视频夹' },
      draft: { draft: { video_folder_name: '' } },
    },
  });
  assert.equal(clearedPack.videoFolderName, '');

  const mapped = indexMappingsBySha([
    { local_sha256: 'a'.repeat(64), role: 'supplement', folder_name: '骑行包视频', media_scope: 'video', remote_id: 'v1' },
  ]);
  assert.equal(mapped.get('a'.repeat(64))?.mediaScope, 'video');
});

test('publish_readiness tracks spaces, per-group folderMatchable, and targetSpace routing', () => {
  const imgSha = '1'.repeat(64);
  const vidSha = '2'.repeat(64);
  const suppVidSha = '3'.repeat(64);
  const pack = {
    folderName: 'BCT0208_tb_999', // 自动占位目录，不可直接按目录匹配图片
    videoFolderName: '骑行包视频',
    allMaterials: [
      { sha256: imgSha, role: 'main', filename: 'm1.jpg', isVideo: false },
      { sha256: vidSha, role: 'video', filename: 'v1.mp4', isVideo: true },
      { sha256: suppVidSha, role: 'supplement', filename: 's1.mp4', contentType: 'video/mp4', isVideo: true },
    ],
  };

  // 仅图片已映射，只缺视频（含 supplement 视频）-> targetSpace='video'
  const counts = computeMaterialReadiness(pack, new Map([[imgSha, { sha256: imgSha }]]));
  assert.deepEqual(counts.spaces.image, { ready: 1, total: 1, missing: 0 });
  assert.deepEqual(counts.spaces.video, { ready: 0, total: 2, missing: 2 });

  const readiness = resolvePublishReadiness({
    selectedCoreId: 'tb_999',
    pack,
    packStatus: 'ready',
    mappingsBySha: new Map([[imgSha, { sha256: imgSha }]]),
  });
  assert.equal(readiness.imagesFolderMatchable, false);
  assert.equal(readiness.videosFolderMatchable, true);

  const actions = getPublishActionStates(readiness);
  assert.equal(actions.images, false, '图片已全部映射，③ 空间选图应启用');
  assert.equal(actions.videos, false, '视频目录明确，④ 空间视频应启用兜底匹配');

  const spec = buildReadinessBadgeSpec(readiness, { platformLabel: '淘宝/千牛', hasVideoSpace: true });
  assert.equal(spec.action, 'open_material_space');
  assert.equal(spec.targetSpace, 'video');

  let openedSpace = '';
  const fakeEl = (tag, attrs, text) => ({ tag, attrs, text });
  const pill = renderReadinessPill(fakeEl, readiness, {
    platformLabel: '淘宝/千牛',
    hasVideoSpace: true,
    onOpenMaterialSpace: (sp) => {
      openedSpace = sp;
    },
  });
  pill.attrs.onClick();
  assert.equal(openedSpace, 'video');

  // 仅视频已映射、缺图片 -> targetSpace='image'，且图片目录不可匹配时 ③ 禁用
  const vidOnlyReadiness = resolvePublishReadiness({
    selectedCoreId: 'tb_999',
    pack,
    packStatus: 'ready',
    mappingsBySha: new Map([
      [vidSha, { sha256: vidSha }],
      [suppVidSha, { sha256: suppVidSha }],
    ]),
  });
  const vidOnlyActions = getPublishActionStates(vidOnlyReadiness);
  assert.equal(vidOnlyActions.images, true, '图片未映射且目录是占位名，③ 应禁用');
  assert.equal(vidOnlyActions.videos, false, '视频已映射，④ 应启用');
  const vidOnlySpec = buildReadinessBadgeSpec(vidOnlyReadiness, { platformLabel: '淘宝/千牛', hasVideoSpace: true });
  assert.equal(vidOnlyReadiness.folderMatchable, false, '缺失的图片空间目录不可匹配时 folderMatchable 必须为 false');
  assert.equal(vidOnlySpec.targetSpace, 'image');
  assert.ok(vidOnlySpec.text.includes('去图片空间上传'), '应直接提示去图片空间上传，而非误报按文件名匹配');
  assert.ok(vidOnlySpec.title.includes('图片空间'));
});

test('TbAdapter.injectVideosFromSpace prefers pack.videoFolderName and returns matchedMappings', async () => {
  let receivedPickerReq = null;
  const adapter = createTbAdapter({
    sendPickerRequest: async (req) => {
      receivedPickerReq = req;
      return {
        ok: true,
        selectedCount: 1,
        selected: [
          {
            sha256: 'e'.repeat(64),
            role: 'video',
            filename: 'demo.mp4',
            remoteId: 'vid_88',
            remoteName: 'demo',
            folderName: req.folderName,
          },
        ],
      };
    },
  });
  const gate = new RiskGate();
  const fakeIframe = { getAttribute: () => 'https://sucai.wangpu.taobao.com/videoSelector.htm?type=video' };
  const fakeOpenBtn = { click() {}, dispatchEvent() {}, closest: () => null };
  const fakeDoc = {
    location: { href: 'https://item.upload.taobao.com/sell/v2/publish.htm' },
    querySelector: (sel) => {
      if (sel === '#sell-field-auctionVideos') return {};
      if (sel === '#sell-field-auctionVideos .emptyVideo') return fakeOpenBtn;
      if (String(sel).includes('videoSelector.htm') || String(sel).includes('.wde-select-sucai iframe')) {
        return fakeIframe;
      }
      return null;
    },
    querySelectorAll: () => [],
  };
  const res = await adapter.injectVideosFromSpace(
    fakeDoc,
    {
      core_id: 'tb_1',
      folder_name: '犀牛漫步 > BCT0208 > v2',
      video_folder_name: '骑行包视频',
      videos: [{ sha256: 'e'.repeat(64), filename: 'demo.mp4', role: 'video' }],
    },
    [],
    gate,
    'tb:shop1',
  );
  assert.equal(res.ok, true);
  assert.equal(receivedPickerReq?.folderName, '骑行包视频');
  assert.equal(res.matchedMappings.length, 1);
  assert.equal(res.matchedMappings[0].folderName, '骑行包视频');
});

test('sync notice labels and dual-space content bar source contracts', () => {
  assert.equal(findChangeShortLabel({ code: 'pack_video_folder' }), '视频目录切换');
  assert.equal(findChangeShortLabel({ code: 'material_image_partial' }), '图片未传完');
  assert.equal(findChangeShortLabel({ code: 'material_video_partial' }), '视频未传完');
  assert.equal(findChangeShortLabel({ code: 'media_supplement_video' }), '补充视频更新');

  const matSrc = fs.readFileSync(path.join(ROOT_DIR, 'content/publish/material_bar.js'), 'utf8');
  assert.ok(matSrc.includes('video_folder_name'), '视频空间锁定目录应独立写入 video_folder_name');
  assert.ok(matSrc.includes('media_scope: mediaScope'), '上传记录与映射应透传 media_scope');
  assert.ok(matSrc.includes('去视频空间传视频 ('), '图片空间上传条应提供跨仓跳转视频空间按钮');
  assert.ok(matSrc.includes('去图片空间传图片 ('), '视频空间上传条应提供跨仓跳转图片空间按钮');
  assert.equal(matSrc.includes('unmappedVideoCount > 0'), false, '图片空间完成态不应再被未传视频拖成 partial');

  const pubSrc = fs.readFileSync(path.join(ROOT_DIR, 'content/publish/publish_bar.js'), 'utf8');
  assert.ok(pubSrc.includes('extractEffectiveVideoFolder'), '发布页应提取独立 video_folder_name');
  assert.ok(pubSrc.includes('video_folder_name: resolvedVideoFolder'), '发布页应联合拉取双仓映射');
  assert.ok(pubSrc.includes('platformInfo.videoSpace'), '发布页就绪胶囊应支持直跳视频空间');

  const sideSrc = fs.readFileSync(path.join(ROOT_DIR, 'sidepanel/sidepanel.js'), 'utf8');
  assert.ok(sideSrc.includes('视频空间（阶段 A）'));
  assert.ok(sideSrc.includes('图片空间（阶段 A）'));
});
