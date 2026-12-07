import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyLocalImportFile,
  collectDroppedFiles,
  isIgnoredImportPath,
  isZipFile,
  renderDamGallery,
  stripFolderPath,
} from '../dashboard/components/dam_gallery.js';

function createMockDom() {
  const prevDocument = globalThis.document;
  const prevFileReader = globalThis.FileReader;
  const prevNode = globalThis.Node;

  class MockNode {
    constructor(tagName) {
      this.tagName = String(tagName || '').toUpperCase();
      this.childNodes = [];
      this.attributes = {};
      this.listeners = {};
      this.style = {};
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.disabled = false;
      this.classList = {
        add: (cls) => {
          const set = new Set(String(this.className || '').split(/\s+/).filter(Boolean));
          set.add(cls);
          this.className = Array.from(set).join(' ');
        },
        remove: (cls) => {
          const set = new Set(String(this.className || '').split(/\s+/).filter(Boolean));
          set.delete(cls);
          this.className = Array.from(set).join(' ');
        },
      };
    }

    appendChild(child) {
      if (child) this.childNodes.push(child);
      return child;
    }

    append(...items) {
      for (const item of items) {
        if (item instanceof MockNode) {
          this.childNodes.push(item);
        } else if (item !== null && item !== undefined) {
          const txt = new MockNode('#TEXT');
          txt.textContent = String(item);
          this.childNodes.push(txt);
        }
      }
    }

    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === 'class') this.className = String(v);
    }

    getAttribute(k) {
      return this.attributes[k] ?? null;
    }

    addEventListener(type, fn) {
      if (!this.listeners[type]) this.listeners[type] = [];
      this.listeners[type].push(fn);
    }

    dispatchEvent(ev) {
      const event = {
        ...ev,
        target: ev?.target || this,
        currentTarget: this,
        preventDefault: ev?.preventDefault || (() => {}),
      };
      for (const fn of this.listeners[event.type] || []) {
        fn(event);
      }
    }

    click() {
      this.clicked = true;
    }

    get firstChild() {
      return this.childNodes[0] || null;
    }

    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) this.childNodes.splice(idx, 1);
    }

    get allText() {
      if (this.tagName === '#TEXT') return this.textContent;
      return this.childNodes.map((c) => c.allText ?? c.textContent ?? '').join('');
    }
  }

  globalThis.Node = MockNode;
  globalThis.document = {
    createElement: (tag) => new MockNode(tag),
    createTextNode: (text) => {
      const n = new MockNode('#TEXT');
      n.textContent = String(text);
      return n;
    },
  };

  globalThis.FileReader = class MockFileReader {
    readAsDataURL(file) {
      const b64 = Buffer.from(file._content || file.name || 'x').toString('base64');
      this.result = `data:${file.type || 'application/octet-stream'};base64,${b64}`;
      queueMicrotask(() => this.onload?.());
    }
  };

  return {
    restore() {
      globalThis.document = prevDocument;
      globalThis.FileReader = prevFileReader;
      globalThis.Node = prevNode;
    },
  };
}

function walkNodes(root, acc = []) {
  acc.push(root);
  for (const c of root.childNodes || []) walkNodes(c, acc);
  return acc;
}

function makeFakeFile({ name, type = '', size = 128, webkitRelativePath = '', content = 'img' }) {
  return { name, type, size, webkitRelativePath, _content: content };
}

test('dam_local_import: path stripping, junk filtering, zip detection & role media classification', () => {
  assert.equal(stripFolderPath('套图/子目录/01.jpg'), '01.jpg');
  assert.equal(stripFolderPath('套图\\子目录\\02.png'), '02.png');

  assert.equal(isIgnoredImportPath('__MACOSX/套图/._01.jpg'), true);
  assert.equal(isIgnoredImportPath('套图/.DS_Store'), true);
  assert.equal(isIgnoredImportPath('套图/Thumbs.db'), true);
  assert.equal(isIgnoredImportPath('.git/HEAD'), true);
  assert.equal(isIgnoredImportPath('./01.jpg'), false);
  assert.equal(isIgnoredImportPath('./sub/02.png'), false);
  assert.equal(isIgnoredImportPath('套图/详情/01.jpg'), false);

  assert.equal(isZipFile({ name: '素材包.ZIP', type: '' }), true);
  assert.equal(isZipFile({ name: '说明.docx', type: 'application/zip' }), false);

  assert.equal(classifyLocalImportFile(makeFakeFile({ name: 'a.jpg', type: 'image/jpeg' }), 'main'), 'media');
  assert.equal(classifyLocalImportFile(makeFakeFile({ name: 'clip.mp4', type: 'video/mp4' }), 'main'), 'unsupported');
  assert.equal(classifyLocalImportFile(makeFakeFile({ name: 'clip.mp4', type: 'video/mp4' }), 'video'), 'media');
  assert.equal(classifyLocalImportFile(makeFakeFile({ name: 'a.jpg', type: 'image/jpeg' }), 'video'), 'unsupported');
  assert.equal(classifyLocalImportFile(makeFakeFile({ name: 'clip.mp4', type: 'video/mp4' }), 'supplement'), 'media');
  assert.equal(classifyLocalImportFile(makeFakeFile({ name: 'pack.zip', type: 'application/zip' }), 'backup'), 'zip');
  assert.equal(classifyLocalImportFile(makeFakeFile({ name: 'pack.zip', type: 'application/zip' }), 'sku', { allowZip: false }), 'unsupported');
  assert.equal(classifyLocalImportFile(makeFakeFile({ name: 'readme.txt', type: 'text/plain' }), 'backup'), 'unsupported');
  assert.equal(classifyLocalImportFile(makeFakeFile({ name: '空文件夹占位', size: 0 }), 'backup'), 'ignore');
});

test('dam_local_import: collectDroppedFiles recursively flattens nested folders (multi-batch) without any directories', async () => {
  const makeFileEntry = (fullPath, name, type = 'image/png') => ({
    isFile: true,
    isDirectory: false,
    name,
    fullPath,
    file: (cb) => cb(makeFakeFile({ name, type, size: 64 })),
  });
  const makeDirEntry = (fullPath, name, batches) => ({
    isFile: false,
    isDirectory: true,
    name,
    fullPath,
    createReader: () => {
      let idx = 0;
      return {
        readEntries: (cb) => {
          cb(idx < batches.length ? batches[idx++] : []);
        },
      };
    },
  });

  const subDir = makeDirEntry('/套图/细节图', '细节图', [
    [makeFileEntry('/套图/细节图/10.jpg', '10.jpg', 'image/jpeg')],
    [makeFileEntry('/套图/细节图/2.jpg', '2.jpg', 'image/jpeg')],
  ]);
  const macJunkDir = makeDirEntry('/套图/__MACOSX', '__MACOSX', [
    [makeFileEntry('/套图/__MACOSX/._2.jpg', '._2.jpg', 'image/jpeg')],
  ]);
  const rootDir = makeDirEntry('/套图', '套图', [
    [
      makeFileEntry('/套图/1.jpg', '1.jpg', 'image/jpeg'),
      makeFileEntry('/套图/.DS_Store', '.DS_Store', 'application/octet-stream'),
      subDir,
      macJunkDir,
    ],
    [makeFileEntry('/套图/补充包.zip', '补充包.zip', 'application/zip')],
  ]);

  const flat = await collectDroppedFiles({
    items: [{ webkitGetAsEntry: () => rootDir }],
  });

  assert.deepEqual(
    flat.map((f) => f.name),
    ['1.jpg', '2.jpg', '10.jpg', '补充包.zip'],
    '嵌套文件夹应全部扁平化展开并按自然序排列，绝不包含目录或系统垃圾文件',
  );
});

test('dam_local_import: folder upload, ZIP extraction summary, drop onto section & single batch refresh', async () => {
  const dom = createMockDom();
  try {
    const uploads = [];
    const refreshNotices = [];
    const root = renderDamGallery({
      product: { core_id: 'man_01', assets: [] },
      onUploadSupplement: async (spec) => {
        uploads.push(spec);
        if (spec.filename.endsWith('.zip')) {
          return {
            extracted_from_zip: true,
            archive_name: spec.filename,
            uploaded_count: 3,
            skipped_count: 1,
            assets: [],
          };
        }
        return { asset_id: `a_${uploads.length}`, filename: spec.filename };
      },
      onRefreshProduct: async (notice) => {
        refreshNotices.push(notice);
      },
    });

    const nodes = walkNodes(root);
    const inputs = nodes.filter((n) => n.tagName === 'INPUT' && n.attributes.type === 'file');
    const fileInput = inputs.find((n) => !('webkitdirectory' in n.attributes));
    const folderInput = inputs.find((n) => 'webkitdirectory' in n.attributes);
    assert.ok(fileInput, '应存在支持图片/视频/ZIP 的文件上传控件');
    assert.ok(String(fileInput.attributes.accept || '').includes('.zip'), '文件上传控件 accept 必须包含 .zip');
    assert.ok(folderInput, '应存在支持 webkitdirectory 的文件夹上传控件');

    // 1. 模拟工具栏「上传文件夹」（含嵌套路径、系统垃圾、不兼容文本、ZIP 包）
    folderInput.dispatchEvent({
      type: 'change',
      target: {
        files: [
          makeFakeFile({ name: '2.png', type: 'image/png', webkitRelativePath: '总目录/主图/2.png' }),
          makeFakeFile({ name: '1.png', type: 'image/png', webkitRelativePath: '总目录/主图/1.png' }),
          makeFakeFile({ name: '.DS_Store', type: '', webkitRelativePath: '总目录/.DS_Store' }),
          makeFakeFile({ name: '说明.txt', type: 'text/plain', webkitRelativePath: '总目录/说明.txt' }),
          makeFakeFile({ name: '套图包.zip', type: 'application/zip', webkitRelativePath: '总目录/压缩包/套图包.zip' }),
          makeFakeFile({ name: '空目录占位', size: 0, webkitRelativePath: '总目录/空目录/' }),
        ],
        value: 'C:\\fakepath',
      },
    });
    await new Promise((r) => setTimeout(r, 30));

    assert.deepEqual(
      uploads.map((u) => ({ filename: u.filename, role: u.role, deferRefresh: u.deferRefresh })),
      [
        { filename: '1.png', role: 'backup', deferRefresh: true },
        { filename: '2.png', role: 'backup', deferRefresh: true },
        { filename: '套图包.zip', role: 'backup', deferRefresh: true },
      ],
      '所有上传文件名必须已剥离文件夹路径，且过滤系统垃圾与非媒体文件',
    );
    assert.equal(refreshNotices.length, 1, '整批导入结束后应仅触发一次商品刷新');
    assert.equal(refreshNotices[0].tone, 'ok');
    assert.ok(refreshNotices[0].text.includes('5 个素材'), `应汇总单文件(2)+ZIP解压(3)=5: ${refreshNotices[0].text}`);
    assert.ok(refreshNotices[0].text.includes('已解压 1 个 ZIP'));
    assert.ok(refreshNotices[0].text.includes('跳过 2 个不兼容文件'));

    // 2. 模拟外部拖拽文件夹到「空间补充区（上传）」
    const supSection = walkNodes(root).find(
      (n) => n.tagName === 'SECTION' && n.attributes['data-dam-section'] === 'supplement',
    );
    assert.ok(supSection);
    uploads.length = 0;
    refreshNotices.length = 0;

    supSection.dispatchEvent({
      type: 'drop',
      dataTransfer: {
        types: ['Files'],
        items: [
          {
            webkitGetAsEntry: () => ({
              isDirectory: true,
              isFile: false,
              name: '拖入目录',
              fullPath: '/拖入目录',
              createReader: () => {
                let done = false;
                return {
                  readEntries: (cb) => {
                    if (done) return cb([]);
                    done = true;
                    cb([
                      {
                        isDirectory: false,
                        isFile: true,
                        name: '实拍.mp4',
                        fullPath: '/拖入目录/实拍.mp4',
                        file: (fcb) => fcb(makeFakeFile({ name: '实拍.mp4', type: 'video/mp4', size: 256 })),
                      },
                    ]);
                  },
                };
              },
            }),
          },
        ],
      },
    });
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].filename, '实拍.mp4');
    assert.equal(uploads[0].role, 'supplement');
    assert.equal(refreshNotices.length, 1);
  } finally {
    dom.restore();
  }
});
