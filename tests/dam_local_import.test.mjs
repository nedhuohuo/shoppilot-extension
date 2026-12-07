import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import {
  classifyLocalImportFile,
  collectDroppedFiles,
  isIgnoredImportPath,
  isZipFile,
  renderDamGallery,
  stripFolderPath,
} from '../dashboard/components/dam_gallery.js';
import { extractMediaFromZipBytes } from '../shared/zip_extract.js';

function testCrc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 构造真实标准 ZIP 字节流，支持 Stored(0)、Deflate(8)、UTF-8/原始 GBK 文件名与加密标志。 */
function buildTestZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf =
      entry.nameBytes instanceof Uint8Array
        ? Buffer.from(entry.nameBytes)
        : Buffer.from(String(entry.name || ''), 'utf8');
    const rawData =
      entry.data instanceof Uint8Array ? Buffer.from(entry.data) : Buffer.from(String(entry.data || ''), 'utf8');
    const method = entry.method ?? 8;
    const compData = method === 8 ? zlib.deflateRawSync(rawData) : rawData;
    const crc = testCrc32(rawData);
    const flags = (entry.utf8 !== false ? 0x0800 : 0) | (entry.encrypted ? 0x0001 : 0);
    const externalAttr = entry.externalAttr ?? 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(flags, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compData.length, 18);
    lfh.writeUInt32LE(rawData.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compData.length, 20);
    cd.writeUInt32LE(rawData.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt32LE(externalAttr, 38);
    cd.writeUInt32LE(offset, 42);

    localParts.push(lfh, nameBuf, compData);
    cdParts.push(cd, nameBuf);
    offset += lfh.length + nameBuf.length + compData.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return new Uint8Array(Buffer.concat([...localParts, cdBuf, eocd]));
}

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
      this.hidden = false;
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

function makeFakeFile({ name, type = '', size = 128, webkitRelativePath = '', content = 'img', bytes = null }) {
  const realBytes = bytes instanceof Uint8Array ? bytes : null;
  return {
    name,
    type,
    size: realBytes ? realBytes.byteLength : size,
    webkitRelativePath,
    _content: content,
    ...(realBytes ? { _bytes: realBytes } : {}),
  };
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

test('dam_local_import: client-side ZIP extraction unpacks nested folders, videos, nested ZIPs, GBK names & rejects encrypted/corrupt', async () => {
  const innerZip = buildTestZip([
    { name: '内层目录/03.webp', data: Buffer.from('RIFF\x00\x00\x00\x00WEBP'), method: 8 },
    { name: '内层目录/demo.mp4', data: Buffer.from('mp4-video-bytes'), method: 0 },
  ]);
  // GBK 编码 "士气.jpg": CA BF C6 F8 2E 6A 70 67
  const gbkNameBytes = new Uint8Array([0xca, 0xbf, 0xc6, 0xf8, 0x2e, 0x6a, 0x70, 0x67]);
  const outerZip = buildTestZip([
    { name: 'XM10106士气章主图/', data: Buffer.alloc(0), method: 0 },
    { name: 'XM10106士气章主图/10.jpg', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]), method: 8 },
    { name: 'XM10106士气章主图/2.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), method: 8 },
    { nameBytes: gbkNameBytes, utf8: false, data: Buffer.from([0xff, 0xd8, 0xff, 0xdb, 9]), method: 0 },
    { name: '__MACOSX/XM10106士气章主图/._2.png', data: Buffer.from('junk'), method: 0 },
    { name: 'XM10106士气章主图/.DS_Store', data: Buffer.from('junk'), method: 0 },
    { name: 'XM10106士气章主图/说明.txt', data: Buffer.from('hello'), method: 8 },
    { name: 'XM10106士气章主图/子包/nested.zip', data: innerZip, method: 0 },
  ]);

  const res = await extractMediaFromZipBytes(outerZip, { role: 'backup' });
  assert.deepEqual(
    res.items.map((it) => ({ filename: it.filename, kind: it.kind })),
    [
      { filename: '2.png', kind: 'image' },
      { filename: '10.jpg', kind: 'image' },
      { filename: '03.webp', kind: 'image' },
      { filename: 'demo.mp4', kind: 'video' },
      { filename: '士气.jpg', kind: 'image' },
    ],
    '应递归扁平提取具体图片与视频，保留 GBK 中文名，绝不包含目录、系统垃圾或 .zip',
  );
  assert.deepEqual(res.skippedFiles, ['说明.txt']);

  // 主图分区应自动跳过视频，仅提取图片
  const mainOnly = await extractMediaFromZipBytes(outerZip, { role: 'main' });
  assert.ok(mainOnly.items.every((it) => it.kind === 'image'));
  assert.ok(mainOnly.skippedFiles.includes('demo.mp4'));

  // 加密 ZIP 应明确报错
  const encZip = buildTestZip([{ name: 'secret.jpg', data: Buffer.from('xxx'), encrypted: true, method: 0 }]);
  await assert.rejects(() => extractMediaFromZipBytes(encZip, { role: 'backup' }), /加密 ZIP/);

  // 非法/损坏 ZIP 应明确报错
  await assert.rejects(() => extractMediaFromZipBytes(new Uint8Array([1, 2, 3, 4]), { role: 'backup' }), /不是有效的 ZIP/);
});

test('dam_local_import: folder upload unpacks ZIPs locally (never uploads .zip), drop onto section & single batch refresh', async () => {
  const dom = createMockDom();
  try {
    const uploads = [];
    const refreshNotices = [];
    const root = renderDamGallery({
      product: { core_id: 'man_01', assets: [] },
      onUploadSupplement: async (spec) => {
        uploads.push(spec);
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

    const nestedPackZip = buildTestZip([
      { name: '子目录/3.jpg', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]), method: 8 },
      { name: '子目录/展示.mp4', data: Buffer.from('video-data'), method: 0 },
      { name: '子目录/清单.pdf', data: Buffer.from('pdf-data'), method: 0 },
      { name: '__MACOSX/子目录/._3.jpg', data: Buffer.from('junk'), method: 0 },
    ]);

    // 1. 模拟工具栏「上传文件夹」（含嵌套路径、系统垃圾、不兼容文本、真实 ZIP 包）
    folderInput.dispatchEvent({
      type: 'change',
      target: {
        files: [
          makeFakeFile({ name: '2.png', type: 'image/png', webkitRelativePath: '总目录/主图/2.png' }),
          makeFakeFile({ name: '1.png', type: 'image/png', webkitRelativePath: '总目录/主图/1.png' }),
          makeFakeFile({ name: '.DS_Store', type: '', webkitRelativePath: '总目录/.DS_Store' }),
          makeFakeFile({ name: '说明.txt', type: 'text/plain', webkitRelativePath: '总目录/说明.txt' }),
          makeFakeFile({
            name: '套图包.zip',
            type: 'application/zip',
            webkitRelativePath: '总目录/压缩包/套图包.zip',
            bytes: nestedPackZip,
          }),
          makeFakeFile({ name: '空目录占位', size: 0, webkitRelativePath: '总目录/空目录/' }),
        ],
        value: 'C:\\fakepath',
      },
    });
    await new Promise((r) => setTimeout(r, 60));

    assert.deepEqual(
      uploads.map((u) => ({ filename: u.filename, role: u.role, deferRefresh: u.deferRefresh })),
      [
        { filename: '1.png', role: 'backup', deferRefresh: true },
        { filename: '2.png', role: 'backup', deferRefresh: true },
        { filename: '3.jpg', role: 'backup', deferRefresh: true },
        { filename: '展示.mp4', role: 'backup', deferRefresh: true },
      ],
      '所有 ZIP 必须在浏览器端直接解压为具体图片/视频，严禁把 .zip 或目录上传给后端',
    );
    assert.ok(uploads.every((u) => !u.filename.toLowerCase().endsWith('.zip')));
    assert.equal(refreshNotices.length, 1, '整批导入结束后应仅触发一次商品刷新');
    assert.equal(refreshNotices[0].tone, 'ok');
    assert.ok(refreshNotices[0].text.includes('4 个素材'), `应汇总单文件(2)+ZIP解压(2)=4: ${refreshNotices[0].text}`);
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

test('dam_local_import: split upload buttons trigger files directly and folder via dropdown menu', () => {
  const dom = createMockDom();
  try {
    const root = renderDamGallery({
      product: { core_id: 'man_02', assets: [] },
      onUploadSupplement: async () => ({ asset_id: 'a1', filename: 'x.jpg' }),
    });

    const nodes = walkNodes(root);
    const inputs = nodes.filter((n) => n.tagName === 'INPUT' && n.attributes.type === 'file');
    const fileInput = inputs.find((n) => !('webkitdirectory' in n.attributes));
    const folderInput = inputs.find((n) => 'webkitdirectory' in n.attributes);
    assert.ok(fileInput && folderInput);

    const splits = nodes.filter((n) => n.attributes['data-dam-upload-split']);
    assert.deepEqual(
      splits.map((n) => n.attributes['data-dam-upload-split']).sort(),
      ['backup', 'supplement', 'toolbar'],
      '工具栏、空间补充区、本地留档区均应使用合并后的拆分上传按钮',
    );

    const supSplit = splits.find((n) => n.attributes['data-dam-upload-split'] === 'supplement');
    const backupSplit = splits.find((n) => n.attributes['data-dam-upload-split'] === 'backup');
    const supNodes = walkNodes(supSplit);
    const backupNodes = walkNodes(backupSplit);

    const supMainBtn = supNodes.find((n) => n.attributes['data-upload-action'] === 'files');
    const supToggleBtn = supNodes.find((n) => n.attributes['data-upload-action'] === 'menu');
    const supMenu = supNodes.find((n) => n.attributes.role === 'menu');
    const supFolderItem = supNodes.find((n) => n.attributes['data-upload-mode'] === 'folder');
    const backupToggleBtn = backupNodes.find((n) => n.attributes['data-upload-action'] === 'menu');
    const backupMenu = backupNodes.find((n) => n.attributes.role === 'menu');

    assert.equal(supMenu.hidden, true);
    assert.equal(supToggleBtn.getAttribute('aria-expanded'), 'false');

    // 1. 点击左侧主按钮直接触发文件/ZIP 选择
    fileInput.clicked = false;
    supMainBtn.dispatchEvent({ type: 'click' });
    assert.equal(fileInput.clicked, true, '点击主按钮应直接触发文件选择');

    // 2. 点击右侧 ▾ 展开菜单，再点另一个分区的 ▾ 应自动收起前一个菜单
    supToggleBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    assert.equal(supMenu.hidden, false);
    assert.equal(supToggleBtn.getAttribute('aria-expanded'), 'true');

    backupToggleBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    assert.equal(supMenu.hidden, true, '打开其他下拉菜单时应自动收起已展开菜单');
    assert.equal(backupMenu.hidden, false);

    // 3. 重新打开补充区菜单并点击「上传文件夹」
    supToggleBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    assert.equal(supMenu.hidden, false);
    folderInput.clicked = false;
    supFolderItem.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    assert.equal(folderInput.clicked, true, '点击菜单中的「上传文件夹」应触发文件夹选择');
    assert.equal(supMenu.hidden, true, '触发后菜单应自动收起');
  } finally {
    dom.restore();
  }
});

test('dam_local_import: compact non-overlapping card tags, multi-select (single/Shift/zone), batch migrate & batch delete', async () => {
  const dom = createMockDom();
  try {
    const deleteCalls = [];
    const root = renderDamGallery({
      product: {
        core_id: 'man_batch_01',
        assets: [
          { asset_id: 'm1', role: 'main', position: 1, filename: 'main1.jpg', width: 800, height: 800 },
          { asset_id: 's1', role: 'supplement', position: 1, filename: 'sup1.jpg', width: 800, height: 800 },
          { asset_id: 'b1', role: 'backup', position: 1, filename: 'bak1.jpg', width: 800, height: 800 },
          { asset_id: 'b2', role: 'backup', position: 2, filename: 'bak2.jpg', width: 800, height: 800 },
          { asset_id: 'b3', role: 'backup', position: 3, filename: 'bak3.jpg', width: 800, height: 800 },
        ],
      },
      onDeleteAsset: async (payload) => {
        deleteCalls.push(payload);
        return { removed_files: payload.asset_ids || [] };
      },
    });

    const findNodes = () => walkNodes(root);

    // 1. 卡片角色标签使用短文本（避免与分辨率 800×800 重叠）
    const rolePills = findNodes().filter((n) => String(n.className || '').includes('dam-role-pill'));
    assert.deepEqual(
      rolePills.map((n) => n.allText),
      ['主图 #1', '补充 #1', '留档 #1', '留档 #2', '留档 #3'],
    );

    // 2. 点击单张复选框 + Shift 连续多选 b1..b3
    const checkB1 = findNodes().find((n) => n.attributes['data-select-asset'] === 'b1');
    assert.ok(checkB1);
    checkB1.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    assert.ok(String(root.className).includes('has-selection'));

    const checkB3 = findNodes().find((n) => n.attributes['data-select-asset'] === 'b3');
    checkB3.dispatchEvent({ type: 'click', shiftKey: true, stopPropagation: () => {} });

    const batchBar = findNodes().find((n) => String(n.className || '').includes('dam-batch-bar'));
    assert.ok(batchBar, '选中素材后应显示底部批量操作浮条');
    assert.ok(batchBar.allText.includes('已选 3 项'), `应选中 b1/b2/b3 共 3 项: ${batchBar.allText}`);

    // 3. 批量迁移 b1..b3 -> 空间补充区
    const batchMoveSelect = findNodes().find((n) => n.attributes['data-dam-batch-move'] === 'true');
    assert.ok(batchMoveSelect);
    batchMoveSelect.value = 'supplement';
    batchMoveSelect.dispatchEvent({ type: 'change', target: batchMoveSelect });

    const supSection = findNodes().find((n) => n.attributes['data-dam-section'] === 'supplement');
    const supCardIds = walkNodes(supSection)
      .filter((n) => n.attributes['data-asset-id'])
      .map((n) => n.attributes['data-asset-id']);
    assert.deepEqual(supCardIds, ['s1', 'b1', 'b2', 'b3'], '3 项留档素材应全部批量迁入空间补充区');

    // 4. 分区「全选」按钮选中全部 4 项补充区素材并执行批量删除
    const selectZoneSup = findNodes().find((n) => n.attributes['data-dam-select-zone'] === 'supplement');
    assert.ok(selectZoneSup);
    selectZoneSup.dispatchEvent({ type: 'click' });

    const batchDelBtn = findNodes().find((n) => n.attributes['data-dam-batch-delete'] === 'true');
    assert.ok(batchDelBtn && !batchDelBtn.disabled);
    assert.ok(batchDelBtn.allText.includes('批量删除 (4)'));
    batchDelBtn.dispatchEvent({ type: 'click' });

    // 确认弹窗中点击确认删除
    const confirmBtn = findNodes().find(
      (n) => n.tagName === 'BUTTON' && n.allText.includes('确认'),
    );
    assert.ok(confirmBtn, '批量删除应打开确认弹窗');
    confirmBtn.dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(deleteCalls.length, 1);
    assert.deepEqual(deleteCalls[0].asset_ids, ['s1', 'b1', 'b2', 'b3']);
    assert.equal(deleteCalls[0].delete_file, true);

    // 5. 仅选中核心发布区主图 m1 时，批量删除按钮应被保护禁用
    const checkM1 = findNodes().find((n) => n.attributes['data-select-asset'] === 'm1');
    checkM1.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    const protectedDelBtn = findNodes().find((n) => n.attributes['data-dam-batch-delete'] === 'true');
    assert.equal(protectedDelBtn.disabled, true, '仅选中核心发布区原件时批量删除应受保护禁用');
  } finally {
    dom.restore();
  }
});

test('dam_local_import: multi-file upload updates progress in-place without rebuilding or flickering existing <video> elements', async () => {
  const dom = createMockDom();
  try {
    let localLoadCount = 0;
    const uploads = [];
    const root = renderDamGallery({
      product: {
        core_id: 'man_video_stable',
        assets: [
          {
            asset_id: 'v_exist',
            sha256: 'a'.repeat(64),
            role: 'video',
            position: 1,
            filename: '主图视频.mp4',
            mime_type: 'video/mp4',
            preview_url: 'https://example.com/v.mp4',
          },
        ],
      },
      loadLocalMediaUrl: async () => {
        localLoadCount += 1;
        return 'blob:video-stable';
      },
      onUploadSupplement: async (spec) => {
        uploads.push(spec.filename);
        await new Promise((r) => setTimeout(r, 5));
        return { asset_id: `u_${uploads.length}`, filename: spec.filename };
      },
      onRefreshProduct: async () => {},
    });

    const initialVideo = walkNodes(root).find((n) => n.tagName === 'VIDEO');
    assert.ok(initialVideo, '应渲染已有视频节点');

    let replaceCalls = 0;
    const origReplaceChildren = root.replaceChildren?.bind(root);
    root.replaceChildren = (...args) => {
      replaceCalls += 1;
      if (origReplaceChildren) return origReplaceChildren(...args);
      root.childNodes = [];
      root.append(...args);
    };

    // 连续上传 3 张图片，验证期间不触发全量 DOM 重建，且已有 <video> 引用纹丝不动
    const fileInput = walkNodes(root).find(
      (n) => n.tagName === 'INPUT' && n.attributes.type === 'file' && !('webkitdirectory' in n.attributes),
    );
    fileInput.dispatchEvent({
      type: 'change',
      target: {
        files: [
          makeFakeFile({ name: 'a.jpg', type: 'image/jpeg' }),
          makeFakeFile({ name: 'b.jpg', type: 'image/jpeg' }),
          makeFakeFile({ name: 'c.jpg', type: 'image/jpeg' }),
        ],
        value: 'C:\\fakepath',
      },
    });
    await new Promise((r) => setTimeout(r, 60));

    assert.deepEqual(uploads, ['a.jpg', 'b.jpg', 'c.jpg']);
    assert.equal(replaceCalls, 0, '上传进度更新不得全量重建画廊 DOM，避免已有视频反复闪烁');
    const afterUploadVideo = walkNodes(root).find((n) => n.tagName === 'VIDEO');
    assert.equal(afterUploadVideo, initialVideo, '上传全程已有 <video> DOM 节点必须保持同一引用');

    // 即使发生交互重绘（如选中视频卡片），也应复用缓存的 <video> 节点不重新解码
    const checkV = walkNodes(root).find((n) => n.attributes['data-select-asset'] === 'v_exist');
    checkV.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    const afterSelectVideo = walkNodes(root).find((n) => n.tagName === 'VIDEO');
    assert.equal(afterSelectVideo, initialVideo, '重绘时应复用已加载的 <video> 节点');
    assert.equal(localLoadCount, 0);
  } finally {
    dom.restore();
  }
});
