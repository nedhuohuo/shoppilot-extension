import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  compareExtensionVersions,
  evaluateExtensionUpdate,
  formatReleaseSize,
  parseExtensionVersion,
} from '../shared/extension_update.js';
import { createUpdateMessageHandlers } from '../background/update_handlers.js';
import { MSG } from '../shared/protocol.js';
import {
  buildRelease,
  deriveChromeExtensionId,
  extractManifestPublicKeyFromPem,
  generateExtensionKeyPem,
  parseEnvFile,
  uploadReleaseZip,
  verifyCrx3Buffer,
} from '../scripts/build_release.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');

test('extension_update compares versions and evaluates hasUpdate / forceUpdate accurately', () => {
  assert.deepEqual(parseExtensionVersion('1.2.3.4'), [1, 2, 3, 4]);
  assert.equal(parseExtensionVersion('v1.0.0'), null);
  assert.equal(compareExtensionVersions('1.0.0', '1.0.1'), -1);
  assert.equal(compareExtensionVersions('1.2', '1.2.0.0'), 0);
  assert.equal(compareExtensionVersions('1.10.0', '1.2.9'), 1);

  const empty = evaluateExtensionUpdate('1.0.0', { available: false, latest: null });
  assert.equal(empty.available, false);
  assert.equal(empty.hasUpdate, false);

  const newer = evaluateExtensionUpdate('1.0.0', {
    available: true,
    latest: {
      version: '1.1.0',
      min_version: '1.0.5',
      changelog: '修复发布页',
      size_bytes: 204800,
      sha256: 'abc123',
    },
  });
  assert.equal(newer.available, true);
  assert.equal(newer.hasUpdate, true);
  assert.equal(newer.forceUpdate, true);
  assert.equal(newer.latest.version, '1.1.0');
  assert.equal(formatReleaseSize(204800), '200 KB');

  const upToDate = evaluateExtensionUpdate('1.1.0', {
    available: true,
    latest: { version: '1.1.0', min_version: '1.0.5' },
  });
  assert.equal(upToDate.hasUpdate, false);
  assert.equal(upToDate.forceUpdate, false);
});

test('build_release.mjs generates deterministic manifest key, Chrome extension ID, and parses .env.release', () => {
  const env = parseEnvFile(`
    # comment
    SHOPPILOT_API_URL="https://shop.example.com:4443"
    SHOPPILOT_ADMIN_USERNAME='admin'
    SHOPPILOT_EXTENSION_KEY_FILE=.release-key.pem
  `);
  assert.equal(env.SHOPPILOT_API_URL, 'https://shop.example.com:4443');
  assert.equal(env.SHOPPILOT_ADMIN_USERNAME, 'admin');
  assert.equal(env.SHOPPILOT_EXTENSION_KEY_FILE, '.release-key.pem');

  const pem = generateExtensionKeyPem();
  const pubB64 = extractManifestPublicKeyFromPem(pem);
  const extId = deriveChromeExtensionId(pubB64);
  assert.match(extId, /^[a-p]{32}$/);
  assert.equal(deriveChromeExtensionId(pubB64), extId);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shoppilot-rel-key-'));
  const keyFile = path.join(tmpDir, 'key.pem');
  const outDir = path.join(tmpDir, 'built');
  fs.writeFileSync(keyFile, pem, 'utf8');
  try {
    const res = buildRelease({
      apiUrl: 'https://nas.example.com:4443/',
      outRel: outDir,
      keyFile,
      repoRoot: EXT_ROOT,
    });
    assert.equal(res.extensionId, extId);
    assert.equal(res.hasFixedKey, true);
    assert.ok(fs.existsSync(res.zipPath));
    assert.match(res.zipSha256, /^[0-9a-f]{64}$/);
    assert.ok(fs.existsSync(res.crxPath), '传入私钥时应同时构建 CRX3 自动更新包');
    assert.match(res.crxSha256, /^[0-9a-f]{64}$/);
    const crxVerified = verifyCrx3Buffer(fs.readFileSync(res.crxPath));
    assert.equal(crxVerified.verified, true);
    assert.equal(crxVerified.extensionId, extId);
    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.key, pubB64);
    assert.equal(manifest.update_url, 'https://nas.example.com:4443/api/ext/v1/extension/updates.xml');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('uploadReleaseZip logs in, uploads multipart zip + crx, and revokes temporary session on completion', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shoppilot-upload-'));
  const zipPath = path.join(tmpDir, 'ext.zip');
  const crxPath = path.join(tmpDir, 'ext.crx');
  fs.writeFileSync(zipPath, Buffer.from('PK\x03\x04fakezip'));
  fs.writeFileSync(crxPath, Buffer.from('Cr24fakecrx'));

  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body });
    if (url.endsWith('/api/ext/v1/auth/login')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, data: { token: 'sess_temp_123' } }),
      };
    }
    if (url.endsWith('/api/ext/v1/admin/extension/releases')) {
      return {
        ok: true,
        status: 201,
        json: async () => ({
          ok: true,
          data: { version: '1.2.0', sha256: 'deadbeef', crx_available: true, published_at: '2026-12-07T04:00:00Z' },
        }),
      };
    }
    if (url.endsWith('/api/ext/v1/auth/logout')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, data: { revoked: true } }),
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    const res = await uploadReleaseZip({
      apiUrl: 'https://nas.example.com:4443',
      zipPath,
      crxPath,
      version: '1.2.0',
      changelog: '修复发布页与更新机制',
      username: 'admin',
      password: 'StrongPassword123',
      fetchImpl: fakeFetch,
    });
    assert.equal(res.version, '1.2.0');
    assert.equal(calls.length, 3);
    assert.equal(calls[0].url, 'https://nas.example.com:4443/api/ext/v1/auth/login');
    assert.equal(calls[1].url, 'https://nas.example.com:4443/api/ext/v1/admin/extension/releases');
    assert.equal(calls[1].headers.Authorization, 'Bearer sess_temp_123');
    assert.ok(calls[1].body instanceof FormData);
    assert.equal(calls[1].body.get('changelog'), '修复发布页与更新机制');
    assert.ok(calls[1].body.get('crx') instanceof Blob);
    assert.equal(calls[1].body.get('crx').name, 'shoppilot-extension-v1.2.0.crx');
    assert.equal(calls[2].url, 'https://nas.example.com:4443/api/ext/v1/auth/logout');
    assert.equal(calls[2].headers.Authorization, 'Bearer sess_temp_123');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('update_handlers enforces first-party sender boundary, caches check result, and sets action badge', async () => {
  let reqCount = 0;
  let badgeState = null;
  let openedExtPage = false;

  const bridge = {
    async requestJson(reqPath, opts) {
      reqCount += 1;
      assert.equal(reqPath, '/api/ext/v1/extension/latest');
      assert.equal(opts.query.current_version, '1.0.0');
      return {
        available: true,
        has_update: true,
        force_update: false,
        latest: { version: '1.1.0', filename: 'shoppilot-extension-v1.1.0.zip', size_bytes: 102400 },
      };
    },
    async requestBinaryBase64(reqPath) {
      if (reqPath === '/api/ext/v1/extension/policy/macos') {
        return { base64: 'PD94bWw=', filename: 'ShopPilot-Chrome-AutoUpdate.mobileconfig', contentType: 'application/x-apple-aspen-config', size: 5 };
      }
      if (reqPath === '/api/ext/v1/extension/policy/windows') {
        return { base64: 'V2lu', filename: 'ShopPilot-Chrome-AutoUpdate.reg', contentType: 'text/plain', size: 3 };
      }
      assert.equal(reqPath, '/api/ext/v1/extension/download');
      return { base64: 'UEs=', filename: 'shoppilot-extension-v1.1.0.zip', contentType: 'application/zip', size: 2 };
    },
  };

  let clock = 1_000_000;
  const runtime = createUpdateMessageHandlers({
    bridge,
    isFirstPartyExtensionSender: (sender) => Boolean(sender?.firstParty),
    getLocalVersion: () => '1.0.0',
    getExtensionId: () => 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    setBadge: async (hasUpdate) => { badgeState = hasUpdate; },
    openExtensionsPage: async () => { openedExtPage = true; return { opened: true }; },
    nowFn: () => clock,
    cacheTtlMs: 60_000,
  });

  await assert.rejects(
    () => runtime.handlers[MSG.EXTENSION_CHECK_UPDATE]({}, { firstParty: false }),
    (err) => err.code === 'FORBIDDEN_SENDER' && err.status === 403,
  );
  await assert.rejects(
    () => runtime.handlers[MSG.EXTENSION_DOWNLOAD_UPDATE]({}, { firstParty: false }),
    (err) => err.code === 'FORBIDDEN_SENDER',
  );

  const first = await runtime.handlers[MSG.EXTENSION_CHECK_UPDATE]({}, { firstParty: true });
  assert.equal(first.hasUpdate, true);
  assert.equal(first.extensionId, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  assert.equal(badgeState, true);
  assert.equal(reqCount, 1);

  // 缓存命中不重复请求
  const cached = await runtime.handlers[MSG.EXTENSION_CHECK_UPDATE]({}, { firstParty: true });
  assert.equal(cached.latest.version, '1.1.0');
  assert.equal(reqCount, 1);

  // force=true 强制刷新
  await runtime.handlers[MSG.EXTENSION_CHECK_UPDATE]({ force: true }, { firstParty: true });
  assert.equal(reqCount, 2);

  const dl = await runtime.handlers[MSG.EXTENSION_DOWNLOAD_UPDATE]({}, { firstParty: true });
  assert.equal(dl.filename, 'shoppilot-extension-v1.1.0.zip');

  await assert.rejects(
    () => runtime.handlers[MSG.EXTENSION_DOWNLOAD_POLICY]({ os: 'macos' }, { firstParty: false }),
    (err) => err.code === 'FORBIDDEN_SENDER',
  );
  const macPolicy = await runtime.handlers[MSG.EXTENSION_DOWNLOAD_POLICY]({ os: 'macos' }, { firstParty: true });
  assert.equal(macPolicy.filename, 'ShopPilot-Chrome-AutoUpdate.mobileconfig');
  const winPolicy = await runtime.handlers[MSG.EXTENSION_DOWNLOAD_POLICY]({ os: 'windows' }, { firstParty: true });
  assert.equal(winPolicy.filename, 'ShopPilot-Chrome-AutoUpdate.reg');

  await runtime.handlers[MSG.EXTENSION_OPEN_EXTENSIONS_PAGE]({}, { firstParty: true });
  assert.equal(openedExtPage, true);
});

test('new extension update modules contain zero innerHTML and zero direct fetch', () => {
  for (const rel of ['shared/extension_update.js', 'background/update_handlers.js']) {
    const src = fs.readFileSync(path.join(EXT_ROOT, rel), 'utf8');
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${rel} must not assign innerHTML`);
    assert.equal(/\bfetch\s*\(/.test(src), false, `${rel} must not call fetch directly`);
  }
});
