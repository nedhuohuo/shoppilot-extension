import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildStoreZipBlob,
  downloadMediaAsset,
  downloadMediaBatch,
  sanitizeDownloadFilename,
} from '../shared/media_download.js';
import { extractMediaFromZipBytes } from '../shared/zip_extract.js';
import { openMediaLightbox } from '../dashboard/components/media_lightbox.js';
import { renderDamGallery } from '../dashboard/components/dam_gallery.js';

class MockNode {
  constructor(tagName = 'div') {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.href = '';
    this.download = '';
    this.rel = '';
    this.src = '';
    this.type = '';
    this.disabled = false;
    this.hidden = false;
    this.style = {};
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.listeners = {};
    const node = this;
    this.classList = {
      add(...cls) {
        const cur = new Set(String(node.className || '').split(/\s+/).filter(Boolean));
        cls.forEach((c) => cur.add(c));
        node.className = Array.from(cur).join(' ');
      },
      remove(...cls) {
        const cur = new Set(String(node.className || '').split(/\s+/).filter(Boolean));
        cls.forEach((c) => cur.delete(c));
        node.className = Array.from(cur).join(' ');
      },
      contains(c) {
        return String(node.className || '').split(/\s+/).includes(c);
      },
    };
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k === 'class') this.className = String(v);
  }
  getAttribute(k) {
    return this.attributes[k] ?? null;
  }
  append(...items) {
    for (const it of items) {
      if (it == null) continue;
      if (typeof it === 'string') {
        this.textContent += it;
      } else {
        it.parentNode = this;
        this.children.push(it);
      }
    }
  }
  appendChild(child) {
    if (!child) return child;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  replaceChildren(...items) {
    this.children = [];
    this.textContent = '';
    this.append(...items);
  }
  get firstChild() {
    return this.children[0] || null;
  }
  removeChild(child) {
    this.children = this.children.filter((c) => c !== child);
    if (child && typeof child === 'object') child.parentNode = null;
    return child;
  }
  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
    }
  }
  addEventListener(type, fn) {
    this.listeners[type] = this.listeners[type] || [];
    this.listeners[type].push(fn);
  }
  removeEventListener(type, fn) {
    if (!this.listeners[type]) return;
    this.listeners[type] = this.listeners[type].filter((f) => f !== fn);
  }
  click() {
    for (const fn of this.listeners.click || []) {
      fn({ target: this, currentTarget: this, stopPropagation() {}, preventDefault() {} });
    }
  }
  findAll(pred) {
    const out = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (pred(n)) out.push(n);
      for (const c of n.children || []) walk(c);
    };
    walk(this);
    return out;
  }
}

function createMockNode(tagName = 'div') {
  return new MockNode(tagName);
}

function installMockDom() {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNode = globalThis.Node;
  const createdAnchors = [];
  const body = createMockNode('body');
  globalThis.Node = MockNode;
  globalThis.document = {
    body,
    documentElement: body,
    activeElement: null,
    createElement(tag) {
      const n = createMockNode(tag);
      if (String(tag).toLowerCase() === 'a') {
        n.click = () => {
          createdAnchors.push({ href: n.href, download: n.download });
        };
      }
      return n;
    },
    createTextNode(text) {
      return String(text);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
  };
  return {
    body,
    createdAnchors,
    restore() {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      globalThis.Node = prevNode;
    },
  };
}

test('media_download: sanitizeDownloadFilename preserves valid ext and infers image/video ext from MIME/URL', () => {
  assert.equal(sanitizeDownloadFilename('主图/1:1?.jpg'), '主图_1_1_.jpg');
  assert.equal(
    sanitizeDownloadFilename('产品介绍视频', { mimeType: 'video/mp4', type: 'video' }),
    '产品介绍视频.mp4',
  );
  assert.equal(
    sanitizeDownloadFilename('detail_01', { url: 'https://cdn.example.com/a/b.webp?x=1', type: 'image' }),
    'detail_01.webp',
  );
  assert.equal(sanitizeDownloadFilename('', { type: 'video' }), 'video.mp4');
});

test('media_download: buildStoreZipBlob creates valid UTF-8 STORE ZIP readable by extractMediaFromZipBytes with deduped names', async () => {
  const imgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const videoBytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
  const zipBlob = buildStoreZipBlob([
    { name: '主图_中文.jpg', bytes: imgBytes },
    { name: '主图_中文.jpg', bytes: imgBytes },
    { name: '展示视频.mp4', bytes: videoBytes },
  ]);

  const zipBytes = new Uint8Array(await zipBlob.arrayBuffer());
  const extracted = await extractMediaFromZipBytes(zipBytes);
  const names = extracted.items.map((f) => f.filename).sort();
  assert.deepEqual(names, ['主图_中文 (2).jpg', '主图_中文.jpg', '展示视频.mp4']);

  const videoEntry = extracted.items.find((f) => f.filename === '展示视频.mp4');
  assert.deepEqual(Array.from(videoEntry.data), Array.from(videoBytes));
});

test('media_download: downloadMediaAsset prefers authenticated local media blob URL for images and videos', async () => {
  const downloads = [];
  const res = await downloadMediaAsset({
    filename: '商品主图视频.mp4',
    sha256: 'abc123',
    url: 'https://cdn.example.com/v.mp4',
    type: 'video',
    loadLocalMediaUrl: async (sha) => `blob:local/${sha}`,
    triggerDownload: (href, filename) => downloads.push({ href, filename }),
  });

  assert.equal(res.source, 'local');
  assert.equal(res.filename, '商品主图视频.mp4');
  assert.deepEqual(downloads, [{ href: 'blob:local/abc123', filename: '商品主图视频.mp4' }]);
});

test('media_download: downloadMediaBatch packs >=2 media items into single STORE ZIP and reports progress', async () => {
  const prevFetch = globalThis.fetch;
  const prevCreateObjectUrl = URL.createObjectURL;
  const prevRevokeObjectUrl = URL.revokeObjectURL;
  const downloads = [];
  const progressEvents = [];
  let createdZipBlob = null;

  globalThis.fetch = async (url) => {
    const content = url.includes('vid')
      ? new Blob([new Uint8Array([0, 0, 0, 1, 2, 3])], { type: 'video/mp4' })
      : new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });
    return { ok: true, blob: async () => content };
  };
  URL.createObjectURL = (blob) => {
    createdZipBlob = blob;
    return 'blob:zip/mock';
  };
  URL.revokeObjectURL = () => {};

  try {
    const res = await downloadMediaBatch(
      [
        { filename: '主图1.jpg', sha256: 'img1', type: 'image' },
        { filename: '主图视频.mp4', sha256: 'vid1', type: 'video' },
      ],
      {
        zipFilename: '测试商品_已选素材_2项.zip',
        loadLocalMediaUrl: async (sha) => `blob:local/${sha}`,
        onProgress: (p) => progressEvents.push(p),
        triggerDownload: (href, filename) => downloads.push({ href, filename }),
      },
    );

    assert.equal(res.mode, 'zip');
    assert.equal(res.succeeded, 2);
    assert.equal(res.failed, 0);
    assert.equal(progressEvents.length, 2);
    assert.deepEqual(downloads, [{ href: 'blob:zip/mock', filename: '测试商品_已选素材_2项.zip' }]);
    assert.ok(createdZipBlob);

    const extracted = await extractMediaFromZipBytes(new Uint8Array(await createdZipBlob.arrayBuffer()));
    assert.deepEqual(
      extracted.items.map((f) => f.filename).sort(),
      ['主图1.jpg', '主图视频.mp4'],
    );
  } finally {
    globalThis.fetch = prevFetch;
    URL.createObjectURL = prevCreateObjectUrl;
    URL.revokeObjectURL = prevRevokeObjectUrl;
  }
});

test('dam_gallery & media_lightbox: expose hover download, menu download, lightbox download, and batch download for images and videos', async () => {
  const dom = installMockDom();
  const prevFetch = globalThis.fetch;
  const prevCreateObjectUrl = URL.createObjectURL;
  const prevRevokeObjectUrl = URL.revokeObjectURL;

  globalThis.fetch = async (url) => ({
    ok: true,
    blob: async () =>
      new Blob([new Uint8Array([1, 2, 3, 4])], {
        type: String(url).includes('vid') ? 'video/mp4' : 'image/jpeg',
      }),
  });
  URL.createObjectURL = () => 'blob:zip/dam-batch';
  URL.revokeObjectURL = () => {};

  try {
    const mount = renderDamGallery({
      product: {
        core_id: 'core_dl_1',
        display_name: '山地车包',
        assets: [
          {
            asset_id: 'img_1',
            sha256: 'sha_img_1',
            role: 'main',
            filename: '主图01.jpg',
            preview_url: 'https://cdn.example.com/1.jpg',
          },
          {
            asset_id: 'vid_1',
            sha256: 'sha_vid_1',
            role: 'video',
            filename: '演示视频.mp4',
            mime_type: 'video/mp4',
            preview_url: 'https://cdn.example.com/1.mp4',
          },
          {
            asset_id: 'bak_1',
            sha256: 'sha_bak_1',
            role: 'backup',
            filename: '留档图.png',
            preview_url: 'https://cdn.example.com/bak.png',
          },
        ],
      },
      loadLocalMediaUrl: async (sha) => `blob:local/${sha}`,
    });
    dom.body.appendChild(mount);

    // 1) 图片与视频卡片缩略图右上角均有快捷下载按钮
    const videoThumbDl = mount.findAll(
      (n) => n.tagName === 'BUTTON' && n.attributes['data-dam-thumb-download'] === 'vid_1',
    )[0];
    assert.ok(videoThumbDl, '视频卡片应包含缩略图快捷下载按钮');
    videoThumbDl.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(dom.createdAnchors.length, 1);
    assert.equal(dom.createdAnchors[0].download, '演示视频.mp4');

    // 2) 单张留档区卡片也应保留 ⋯ 菜单并提供「下载原件」
    const backupMenuDl = mount.findAll(
      (n) => n.tagName === 'BUTTON' && n.attributes['data-dam-download-asset'] === 'bak_1',
    )[0];
    assert.ok(backupMenuDl, '单项留档卡应提供菜单「下载原件」');
    backupMenuDl.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(dom.createdAnchors.length, 2);
    assert.equal(dom.createdAnchors[1].download, '留档图.png');

    // 3) 多选图片 + 视频后，批量操作栏出现「批量下载 (2)」并触发 ZIP 打包下载
    const selectBtns = mount.findAll(
      (n) => n.tagName === 'BUTTON' && String(n.className).includes('dam-select-check'),
    );
    selectBtns[0].click();
    const selectBtnsAfter = mount.findAll(
      (n) => n.tagName === 'BUTTON' && String(n.className).includes('dam-select-check'),
    );
    selectBtnsAfter[1].click();

    const batchDlBtn = mount.findAll(
      (n) => n.tagName === 'BUTTON' && n.attributes['data-dam-batch-download'] === 'true',
    )[0];
    assert.ok(batchDlBtn, '批量操作栏应包含批量下载按钮');
    batchDlBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(dom.createdAnchors.length, 3);
    assert.equal(dom.createdAnchors[2].download, '山地车包_已选素材_2项.zip');

    // 4) 大图/视频灯箱头部提供「下载」按钮
    const lb = openMediaLightbox({
      items: [
        {
          type: 'video',
          sha256: 'sha_vid_1',
          filename: '演示视频.mp4',
          title: '主图视频 #1 · 演示视频.mp4',
        },
      ],
      loadLocalMediaUrl: async (sha) => `blob:local/${sha}`,
    });
    const lbDlBtn = lb.element.findAll(
      (n) => n.tagName === 'BUTTON' && String(n.className).includes('media-lb-download'),
    )[0];
    assert.ok(lbDlBtn, '媒体灯箱头部应提供下载按钮');
    lbDlBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(dom.createdAnchors.length, 4);
    assert.equal(dom.createdAnchors[3].download, '演示视频.mp4');
    lb.close();
  } finally {
    globalThis.fetch = prevFetch;
    URL.createObjectURL = prevCreateObjectUrl;
    URL.revokeObjectURL = prevRevokeObjectUrl;
    dom.restore();
  }
});
