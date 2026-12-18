#!/usr/bin/env node
/**
 * ShopPilot Extension 固定后端 API 打包与直传 NAS 发版脚本。
 *
 * 常用用法：
 *   1. 仅本地构建：
 *      node scripts/build_release.mjs --api https://api.example.com [--out dist/shoppilot-extension]
 *   2. 首次生成固定扩展密钥（保证多台电脑扩展 ID 永久一致，私钥绝不入库）：
 *      node scripts/build_release.mjs --generate-key .release-key.pem
 *   3. 打包并直传 NAS 后端（自动读取被 .gitignore 忽略的 .env.release，或命令行传参）：
 *      npm run release -- --changelog "修复发布页素材匹配"
 *      # 等价于：
 *      node scripts/build_release.mjs --api https://api.example.com \
 *        --key-file .release-key.pem --upload \
 *        --username admin --password '***' [--totp 123456] \
 *        --changelog "修复发布页素材匹配"
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const RUNTIME_ENTRIES = [
  'manifest.json',
  'background',
  'content',
  'dashboard',
  'shared',
  'sidepanel',
];

export function parseEnvFile(text) {
  const result = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    if (key) result[key] = val;
  }
  return result;
}

export function loadReleaseEnv(repoRoot = REPO_ROOT, explicitEnvFile = '') {
  const envPath = explicitEnvFile
    ? path.resolve(repoRoot, explicitEnvFile)
    : path.join(repoRoot, '.env.release');
  if (!fs.existsSync(envPath)) return {};
  return parseEnvFile(fs.readFileSync(envPath, 'utf8'));
}

export function generateExtensionKeyPem() {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return privateKey;
}

export function extractManifestPublicKeyFromPem(keyInput) {
  const clean = String(keyInput || '').trim();
  if (!clean) return '';
  if (clean.includes('-----BEGIN ')) {
    const pubKey = crypto.createPublicKey(clean);
    const der = pubKey.export({ type: 'spki', format: 'der' });
    return Buffer.from(der).toString('base64');
  }
  const compact = clean.replace(/\s+/g, '');
  const der = Buffer.from(compact, 'base64');
  if (der.length < 32 || der.toString('base64') !== compact) {
    throw new Error('无效的扩展公钥格式（请提供 PEM 密钥文件或 Base64 DER 公钥）');
  }
  return compact;
}

export function deriveChromeExtensionId(publicKeyBase64) {
  const clean = String(publicKeyBase64 || '').replace(/\s+/g, '');
  if (!clean) return '';
  const der = Buffer.from(clean, 'base64');
  if (der.length < 32) {
    throw new Error('扩展公钥长度异常，无法推导扩展 ID');
  }
  const hex = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
  let out = '';
  for (const ch of hex) {
    out += String.fromCharCode('a'.charCodeAt(0) + parseInt(ch, 16));
  }
  return out;
}

export function normalizeTargetApi(raw) {
  if (!raw) {
    throw new Error('请通过 --api https://your-api-host 或环境变量 SHOPPILOT_API_URL 指定固定后端 API 地址');
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`无效的 API 地址：${raw}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`API 地址必须为 http:// 或 https:// 协议：${raw}`);
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const normalized = `${parsed.origin}${cleanPath}`;
  const originPattern = `${parsed.protocol}//${parsed.hostname}/*`;
  const isLoopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname.toLowerCase());
  return { normalized, originPattern, isLoopback };
}

export function parseArgs(argv, env = process.env, fileEnv = {}) {
  const merged = { ...fileEnv, ...env };
  const opts = {
    apiUrl: merged.SHOPPILOT_API_URL || '',
    outRel: 'dist/shoppilot-extension',
    noZip: false,
    key: merged.SHOPPILOT_EXTENSION_KEY || '',
    keyFile: merged.SHOPPILOT_EXTENSION_KEY_FILE || '',
    generateKeyPath: '',
    upload: false,
    changelog: merged.SHOPPILOT_RELEASE_CHANGELOG || '',
    changelogFile: '',
    minVersion: merged.SHOPPILOT_RELEASE_MIN_VERSION || '',
    allowDowngrade: false,
    username: merged.SHOPPILOT_ADMIN_USERNAME || 'admin',
    password: merged.SHOPPILOT_ADMIN_PASSWORD || '',
    totpCode: merged.SHOPPILOT_ADMIN_TOTP || '',
    sessionToken: merged.SHOPPILOT_ADMIN_SESSION_TOKEN || '',
    envFile: '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const nextVal = () => (argv[i + 1] !== undefined ? argv[++i] : '');
    if (arg === '--api') opts.apiUrl = nextVal();
    else if (arg.startsWith('--api=')) opts.apiUrl = arg.slice('--api='.length);
    else if (arg === '--out') opts.outRel = nextVal();
    else if (arg.startsWith('--out=')) opts.outRel = arg.slice('--out='.length);
    else if (arg === '--no-zip') opts.noZip = true;
    else if (arg === '--key') opts.key = nextVal();
    else if (arg.startsWith('--key=')) opts.key = arg.slice('--key='.length);
    else if (arg === '--key-file') opts.keyFile = nextVal();
    else if (arg.startsWith('--key-file=')) opts.keyFile = arg.slice('--key-file='.length);
    else if (arg === '--generate-key') opts.generateKeyPath = nextVal();
    else if (arg.startsWith('--generate-key=')) opts.generateKeyPath = arg.slice('--generate-key='.length);
    else if (arg === '--upload') opts.upload = true;
    else if (arg === '--changelog') opts.changelog = nextVal();
    else if (arg.startsWith('--changelog=')) opts.changelog = arg.slice('--changelog='.length);
    else if (arg === '--changelog-file') opts.changelogFile = nextVal();
    else if (arg.startsWith('--changelog-file=')) opts.changelogFile = arg.slice('--changelog-file='.length);
    else if (arg === '--min-version') opts.minVersion = nextVal();
    else if (arg.startsWith('--min-version=')) opts.minVersion = arg.slice('--min-version='.length);
    else if (arg === '--allow-downgrade') opts.allowDowngrade = true;
    else if (arg === '--username') opts.username = nextVal();
    else if (arg.startsWith('--username=')) opts.username = arg.slice('--username='.length);
    else if (arg === '--password') opts.password = nextVal();
    else if (arg.startsWith('--password=')) opts.password = arg.slice('--password='.length);
    else if (arg === '--totp') opts.totpCode = nextVal();
    else if (arg.startsWith('--totp=')) opts.totpCode = arg.slice('--totp='.length);
    else if (arg === '--session-token') opts.sessionToken = nextVal();
    else if (arg.startsWith('--session-token=')) opts.sessionToken = arg.slice('--session-token='.length);
    else if (arg === '--env-file') opts.envFile = nextVal();
    else if (arg.startsWith('--env-file=')) opts.envFile = arg.slice('--env-file='.length);
  }

  for (const k of ['apiUrl', 'key', 'keyFile', 'generateKeyPath', 'changelog', 'changelogFile', 'minVersion', 'username', 'password', 'totpCode', 'sessionToken', 'envFile']) {
    opts[k] = String(opts[k] || '').trim();
  }
  return opts;
}

function copyFiltered(src, dst) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (entry === '.DS_Store' || entry === '__pycache__') continue;
      copyFiltered(path.join(src, entry), path.join(dst, entry));
    }
    return;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

export function resolvePublicKey({ key = '', keyFile = '', repoRoot = REPO_ROOT } = {}) {
  if (key) {
    return extractManifestPublicKeyFromPem(key);
  }
  if (keyFile) {
    const resolved = path.resolve(repoRoot, keyFile);
    if (!fs.existsSync(resolved)) {
      throw new Error(`找不到扩展密钥文件：${resolved}`);
    }
    return extractManifestPublicKeyFromPem(fs.readFileSync(resolved, 'utf8'));
  }
  return '';
}

export function resolvePrivateKeyPem({ key = '', keyFile = '', repoRoot = REPO_ROOT } = {}) {
  let raw = '';
  if (key) {
    raw = String(key).trim();
  } else if (keyFile) {
    const resolved = path.resolve(repoRoot, keyFile);
    if (!fs.existsSync(resolved)) {
      throw new Error(`找不到扩展密钥文件：${resolved}`);
    }
    raw = fs.readFileSync(resolved, 'utf8').trim();
  }
  if (!raw || !raw.includes('PRIVATE KEY-----')) {
    return '';
  }
  // 校验私钥格式有效
  crypto.createPrivateKey(raw);
  return raw;
}

function encodeProtobufVarint(num) {
  let n = BigInt(num);
  const out = [];
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n > 0n) byte |= 0x80;
    out.push(byte);
  } while (n > 0n);
  return Buffer.from(out);
}

function encodeProtobufBytesField(fieldNumber, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const tag = encodeProtobufVarint((BigInt(fieldNumber) << 3n) | 2n);
  const len = encodeProtobufVarint(buf.length);
  return Buffer.concat([tag, len, buf]);
}

function decodeProtobufVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: Number(result), nextOffset: pos };
    }
    shift += 7n;
    if (shift > 63n) throw new Error('CRX3 protobuf varint 溢出');
  }
  throw new Error('CRX3 protobuf varint 截断');
}

function parseProtobufFields(buf) {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const { value: key, nextOffset: afterKey } = decodeProtobufVarint(buf, pos);
    pos = afterKey;
    const fieldNumber = key >> 3;
    const wireType = key & 0x7;
    if (wireType !== 2) {
      throw new Error(`CRX3 protobuf 不支持的 wireType=${wireType}`);
    }
    const { value: len, nextOffset: afterLen } = decodeProtobufVarint(buf, pos);
    pos = afterLen;
    if (pos + len > buf.length) {
      throw new Error('CRX3 protobuf 长度越界');
    }
    fields.push({ fieldNumber, data: buf.subarray(pos, pos + len) });
    pos += len;
  }
  return fields;
}

/**
 * 按 Chromium CRX3 规范（components/crx_file/crx3.proto）将扩展 ZIP 签名为 CRX3 包。
 */
export function buildCrx3Buffer(zipBytes, privateKeyPem) {
  const zipBuf = Buffer.isBuffer(zipBytes) ? zipBytes : Buffer.from(zipBytes);
  const privKey = crypto.createPrivateKey(privateKeyPem);
  const pubKey = crypto.createPublicKey(privKey);
  const spkiDer = Buffer.from(pubKey.export({ type: 'spki', format: 'der' }));
  const crxId = crypto.createHash('sha256').update(spkiDer).digest().subarray(0, 16);

  const signedHeaderData = encodeProtobufBytesField(1, crxId);
  const signPrefix = Buffer.from('CRX3 SignedData\0', 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(signedHeaderData.length, 0);
  const signature = crypto.sign(
    'RSA-SHA256',
    Buffer.concat([signPrefix, lenBuf, signedHeaderData, zipBuf]),
    privKey,
  );

  const keyProof = Buffer.concat([
    encodeProtobufBytesField(1, spkiDer),
    encodeProtobufBytesField(2, signature),
  ]);
  const header = Buffer.concat([
    encodeProtobufBytesField(2, keyProof),
    encodeProtobufBytesField(10000, signedHeaderData),
  ]);

  const magic = Buffer.from('Cr24', 'ascii');
  const versionBuf = Buffer.alloc(4);
  versionBuf.writeUInt32LE(3, 0);
  const headerLenBuf = Buffer.alloc(4);
  headerLenBuf.writeUInt32LE(header.length, 0);

  return Buffer.concat([magic, versionBuf, headerLenBuf, header, zipBuf]);
}

/**
 * 解析并加密验签 CRX3 二进制包（用于构建自检与单测）。
 */
export function verifyCrx3Buffer(crxBytes) {
  const buf = Buffer.isBuffer(crxBytes) ? crxBytes : Buffer.from(crxBytes);
  if (buf.length < 16 || buf.subarray(0, 4).toString('ascii') !== 'Cr24') {
    throw new Error('无效 CRX3 魔数');
  }
  const version = buf.readUInt32LE(4);
  if (version !== 3) {
    throw new Error(`非 CRX3 版本: ${version}`);
  }
  const headerLen = buf.readUInt32LE(8);
  if (headerLen <= 0 || 12 + headerLen >= buf.length) {
    throw new Error('CRX3 头部长度非法');
  }
  const headerBuf = buf.subarray(12, 12 + headerLen);
  const zipBuf = buf.subarray(12 + headerLen);
  const headerFields = parseProtobufFields(headerBuf);
  const proofField = headerFields.find((f) => f.fieldNumber === 2);
  const signedDataField = headerFields.find((f) => f.fieldNumber === 10000);
  if (!proofField || !signedDataField) {
    throw new Error('CRX3 缺少 RSA 证明或 signed_header_data');
  }
  const proofFields = parseProtobufFields(proofField.data);
  const publicKeyDer = proofFields.find((f) => f.fieldNumber === 1)?.data;
  const signature = proofFields.find((f) => f.fieldNumber === 2)?.data;
  const signedFields = parseProtobufFields(signedDataField.data);
  const crxId = signedFields.find((f) => f.fieldNumber === 1)?.data;
  if (!publicKeyDer || !signature || !crxId || crxId.length !== 16) {
    throw new Error('CRX3 证明或 crx_id 结构不完整');
  }
  const expectedCrxId = crypto.createHash('sha256').update(publicKeyDer).digest().subarray(0, 16);
  if (!crxId.equals(expectedCrxId)) {
    throw new Error('CRX3 crx_id 与公钥不匹配');
  }
  const signPrefix = Buffer.from('CRX3 SignedData\0', 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(signedDataField.data.length, 0);
  const pubKeyObj = crypto.createPublicKey({ key: publicKeyDer, format: 'der', type: 'spki' });
  const verified = crypto.verify(
    'RSA-SHA256',
    Buffer.concat([signPrefix, lenBuf, signedDataField.data, zipBuf]),
    pubKeyObj,
    signature,
  );
  if (!verified) {
    throw new Error('CRX3 RSA-SHA256 验签失败');
  }
  const extensionId = deriveChromeExtensionId(publicKeyDer.toString('base64'));
  return { version, extensionId, zipSize: zipBuf.length, headerSize: headerLen, verified: true };
}

export function buildRelease({
  apiUrl,
  outRel = 'dist/shoppilot-extension',
  noZip = false,
  key = '',
  keyFile = '',
  repoRoot = REPO_ROOT,
} = {}) {
  const { normalized, originPattern, isLoopback } = normalizeTargetApi(apiUrl);
  const outDir = path.resolve(repoRoot, outRel);
  const manifestPublicKey = resolvePublicKey({ key, keyFile, repoRoot });
  const privateKeyPem = resolvePrivateKeyPem({ key, keyFile, repoRoot });
  const extensionId = manifestPublicKey ? deriveChromeExtensionId(manifestPublicKey) : '';
  const updateUrl = manifestPublicKey ? `${normalized}/api/ext/v1/extension/updates.xml` : '';

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  for (const rel of RUNTIME_ENTRIES) {
    const src = path.join(repoRoot, rel);
    if (!fs.existsSync(src)) continue;
    copyFiltered(src, path.join(outDir, rel));
  }

  // 1. 静态写入 shared/config.js
  const configPath = path.join(outDir, 'shared', 'config.js');
  const configSrc = `/**
 * ShopPilot 后端服务固定绑定配置（由 build_release.mjs 构建生成）。
 */

export const APP_NAME = 'ShopPilot 商翼工作台';
export const API_BASE_URL = ${JSON.stringify(normalized)};
`;
  fs.writeFileSync(configPath, configSrc, 'utf8');

  // 2. 静态更新 manifest.json 的 host_permissions 与可选固定 key
  const manifestPath = path.join(outDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const existingHosts = Array.isArray(manifest.host_permissions) ? manifest.host_permissions : [];
  const filteredHosts = isLoopback
    ? existingHosts
    : existingHosts.filter((h) => h !== 'http://127.0.0.1/*' && h !== 'http://localhost/*');
  if (!filteredHosts.includes(originPattern)) {
    filteredHosts.unshift(originPattern);
  }
  manifest.host_permissions = filteredHosts;
  delete manifest.optional_host_permissions;
  if (manifestPublicKey) {
    manifest.key = manifestPublicKey;
    manifest.update_url = updateUrl;
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  let zipPath = '';
  let zipSha256 = '';
  let zipSize = 0;
  let crxPath = '';
  let crxSha256 = '';
  let crxSize = 0;
  if (!noZip) {
    zipPath = `${outDir}.zip`;
    fs.rmSync(zipPath, { force: true });
    execFileSync('zip', ['-rq', zipPath, '.'], { cwd: outDir, stdio: 'inherit' });
    const zipBytes = fs.readFileSync(zipPath);
    zipSha256 = crypto.createHash('sha256').update(zipBytes).digest('hex');
    zipSize = zipBytes.length;

    if (privateKeyPem) {
      crxPath = `${outDir}.crx`;
      const crxBytes = buildCrx3Buffer(zipBytes, privateKeyPem);
      verifyCrx3Buffer(crxBytes);
      fs.writeFileSync(crxPath, crxBytes);
      crxSha256 = crypto.createHash('sha256').update(crxBytes).digest('hex');
      crxSize = crxBytes.length;
    }
  }

  return {
    outDir,
    zipPath,
    zipSha256,
    zipSize,
    crxPath,
    crxSha256,
    crxSize,
    updateUrl,
    version: String(manifest.version || ''),
    apiBaseUrl: normalized,
    originPattern,
    extensionId,
    hasFixedKey: Boolean(manifestPublicKey),
  };
}

export async function uploadReleaseZip({
  apiUrl,
  zipPath,
  crxPath = '',
  version = '',
  changelog = '',
  minVersion = '',
  allowDowngrade = false,
  username = 'admin',
  password = '',
  totpCode = '',
  sessionToken = '',
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  const { normalized } = normalizeTargetApi(apiUrl);
  if (!zipPath || !fs.existsSync(zipPath)) {
    throw new Error(`找不到待上传的发行压缩包：${zipPath}`);
  }

  let activeToken = String(sessionToken || '').trim();
  let createdTempSession = false;

  if (!activeToken) {
    if (!username || !password) {
      throw new Error(
        '上传至 NAS 后端需要管理员认证：请提供 --session-token 或 --username + --password（也可写在本地 .env.release）',
      );
    }
    const loginRes = await fetchImpl(`${normalized}/api/ext/v1/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        username,
        password,
        totp_code: totpCode || '',
        client_type: 'release_cli',
      }),
    });
    const loginPayload = await loginRes.json().catch(() => ({}));
    if (!loginRes.ok) {
      if (loginPayload?.totp_required || loginPayload?.code === 'totp_required') {
        throw new Error('管理员账号已开启 2FA，请通过 --totp <6位动态码> 传入验证码后重试');
      }
      throw new Error(
        `管理员登录失败 (HTTP ${loginRes.status}): ${loginPayload?.error || loginPayload?.code || 'unknown_error'}`,
      );
    }
    const data = loginPayload?.ok === true && loginPayload?.data ? loginPayload.data : loginPayload;
    activeToken = String(data?.token || data?.session_token || '').trim();
    if (!activeToken) {
      throw new Error('登录响应未返回 token');
    }
    createdTempSession = true;
  }

  try {
    const zipBytes = fs.readFileSync(zipPath);
    const filename = version ? `shoppilot-extension-v${version}.zip` : path.basename(zipPath);
    const form = new FormData();
    form.append('file', new Blob([zipBytes], { type: 'application/zip' }), filename);
    // 同批次同步上传已签名的 CRX3 包，确保 NAS 自动更新清单 updates.xml 同步升级
    if (crxPath && fs.existsSync(crxPath)) {
      const crxBytes = fs.readFileSync(crxPath);
      const crxFilename = version ? `shoppilot-extension-v${version}.crx` : path.basename(crxPath);
      form.append('crx', new Blob([crxBytes], { type: 'application/x-chrome-extension' }), crxFilename);
    }
    if (changelog) form.append('changelog', changelog);
    if (minVersion) form.append('min_version', minVersion);
    if (allowDowngrade) form.append('allow_downgrade', 'true');

    const uploadRes = await fetchImpl(`${normalized}/api/ext/v1/admin/extension/releases`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${activeToken}`,
        Accept: 'application/json',
      },
      body: form,
    });
    const uploadPayload = await uploadRes.json().catch(() => ({}));
    if (!uploadRes.ok) {
      throw new Error(
        `上传发行包失败 (HTTP ${uploadRes.status}): ${uploadPayload?.error || uploadPayload?.code || 'unknown_error'}`,
      );
    }
    return uploadPayload?.ok === true && uploadPayload?.data ? uploadPayload.data : uploadPayload;
  } finally {
    if (createdTempSession && activeToken) {
      try {
        await fetchImpl(`${normalized}/api/ext/v1/auth/logout`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${activeToken}`,
            Accept: 'application/json',
          },
        });
      } catch {
        // 登出清理失败不影响已成功的发布结果
      }
    }
  }
}

async function main() {
  const rawArgv = process.argv.slice(2);
  let explicitEnvFile = '';
  for (let i = 0; i < rawArgv.length; i += 1) {
    if (rawArgv[i] === '--env-file' && rawArgv[i + 1]) explicitEnvFile = rawArgv[i + 1];
    else if (rawArgv[i].startsWith('--env-file=')) explicitEnvFile = rawArgv[i].slice('--env-file='.length);
  }
  const fileEnv = loadReleaseEnv(REPO_ROOT, explicitEnvFile);
  const opts = parseArgs(rawArgv, process.env, fileEnv);

  if (opts.generateKeyPath) {
    const target = path.resolve(REPO_ROOT, opts.generateKeyPath);
    if (fs.existsSync(target)) {
      throw new Error(`目标密钥文件已存在，为防误覆盖已中止：${target}`);
    }
    const pem = generateExtensionKeyPem();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, pem, { encoding: 'utf8', mode: 0o600 });
    const pubB64 = extractManifestPublicKeyFromPem(pem);
    const extId = deriveChromeExtensionId(pubB64);
    console.log(`[build_release] 已生成固定扩展私钥 (0600，切勿提交到 Git): ${target}`);
    console.log(`[build_release] 推导的固定 32 位扩展 ID: ${extId}`);
    console.log(`[build_release] 可将以上 ID 填入 NAS docker-compose.yml 的 PDD_ALLOWED_EXTENSION_IDS`);
    return;
  }

  if (opts.upload && opts.noZip) {
    throw new Error('--upload 需要上传 zip 发行包，不能与 --no-zip 同时使用');
  }

  let changelog = opts.changelog;
  if (!changelog && opts.changelogFile) {
    const clPath = path.resolve(REPO_ROOT, opts.changelogFile);
    changelog = fs.readFileSync(clPath, 'utf8').trim();
  }

  const built = buildRelease({
    apiUrl: opts.apiUrl,
    outRel: opts.outRel,
    noZip: opts.noZip,
    key: opts.key,
    keyFile: opts.keyFile,
    repoRoot: REPO_ROOT,
  });

  console.log(`[build_release] 已生成绑定固定 API 的扩展目录: ${built.outDir}`);
  console.log(`[build_release] 扩展版本: v${built.version}`);
  console.log(`[build_release] 绑定后端 API: ${built.apiBaseUrl}`);
  console.log(`[build_release] 静态主机权限: ${built.originPattern}`);
  if (built.extensionId) {
    console.log(`[build_release] 固定扩展 ID (manifest.key): ${built.extensionId}`);
  } else {
    console.log('[build_release] 提示：未指定 --key / --key-file，建议配置固定密钥以保持多端扩展 ID 一致');
  }
  if (built.zipPath) {
    console.log(`[build_release] 已生成分发压缩包: ${built.zipPath} (${built.zipSize} bytes, sha256=${built.zipSha256})`);
  }
  if (built.crxPath) {
    console.log(`[build_release] 已生成 CRX3 自更新包: ${built.crxPath} (${built.crxSize} bytes, sha256=${built.crxSha256})`);
    console.log(`[build_release] Chrome 自动更新清单 (update_url): ${built.updateUrl}`);
  }

  if (opts.upload) {
    console.log(`[build_release] 正在上传 v${built.version} 至 NAS 后端 ${built.apiBaseUrl}...`);
    const uploaded = await uploadReleaseZip({
      apiUrl: built.apiBaseUrl,
      zipPath: built.zipPath,
      crxPath: built.crxPath,
      version: built.version,
      changelog,
      minVersion: opts.minVersion,
      allowDowngrade: opts.allowDowngrade,
      username: opts.username,
      password: opts.password,
      totpCode: opts.totpCode,
      sessionToken: opts.sessionToken,
    });
    console.log(
      `[build_release] 上传发布成功！版本 v${uploaded.version} · sha256=${uploaded.sha256} · 发布时间=${uploaded.published_at}`,
    );
  }
}

const isMainModule =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  main().catch((err) => {
    console.error(`[build_release] 错误: ${err?.message || err}`);
    process.exit(1);
  });
}
