#!/usr/bin/env node
/**
 * ShopPilot Extension 固定后端 API 打包脚本。
 *
 * 用法：
 *   node scripts/build_release.mjs --api https://api.example.com [--out dist/shoppilot-extension]
 *
 * 作用：
 * 1. 将运行时插件源码复制到输出目录（排除 tests/、scripts/、dist/、.git/、文档等）；
 * 2. 将输出目录中的 shared/config.js 的 API_BASE_URL 静态锁定为传入的 --api 地址；
 * 3. 将输出目录中的 manifest.json 的 host_permissions 静态锁定为目标 API 域名（移除 localhost/127.0.0.1，除非目标本身是回环地址）；
 * 4. 打包生成可直接分发的 dist/shoppilot-extension.zip（已被 .gitignore 忽略，绝不提交进开源仓库）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const RUNTIME_ENTRIES = [
  'manifest.json',
  'background',
  'content',
  'dashboard',
  'shared',
  'sidepanel',
];

function parseArgs(argv) {
  let apiUrl = process.env.SHOPPILOT_API_URL || '';
  let outRel = 'dist/shoppilot-extension';
  let noZip = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--api' && argv[i + 1]) {
      apiUrl = argv[++i];
    } else if (arg.startsWith('--api=')) {
      apiUrl = arg.slice('--api='.length);
    } else if (arg === '--out' && argv[i + 1]) {
      outRel = argv[++i];
    } else if (arg.startsWith('--out=')) {
      outRel = arg.slice('--out='.length);
    } else if (arg === '--no-zip') {
      noZip = true;
    }
  }
  return { apiUrl: String(apiUrl || '').trim(), outRel, noZip };
}

function normalizeTargetApi(raw) {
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

function main() {
  const { apiUrl, outRel, noZip } = parseArgs(process.argv.slice(2));
  const { normalized, originPattern, isLoopback } = normalizeTargetApi(apiUrl);
  const outDir = path.resolve(REPO_ROOT, outRel);

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  for (const rel of RUNTIME_ENTRIES) {
    const src = path.join(REPO_ROOT, rel);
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

  // 2. 静态更新 manifest.json 的 host_permissions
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
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  console.log(`[build_release] 已生成绑定固定 API 的扩展目录: ${outDir}`);
  console.log(`[build_release] 绑定后端 API: ${normalized}`);
  console.log(`[build_release] 静态主机权限: ${originPattern}`);

  if (!noZip) {
    const zipPath = `${outDir}.zip`;
    fs.rmSync(zipPath, { force: true });
    execFileSync('zip', ['-rq', zipPath, '.'], { cwd: outDir, stdio: 'inherit' });
    console.log(`[build_release] 已生成分发压缩包: ${zipPath}`);
  }
}

try {
  main();
} catch (err) {
  console.error(`[build_release] 错误: ${err?.message || err}`);
  process.exit(1);
}
