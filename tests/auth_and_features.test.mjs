/**
 * Chrome 插件多租户认证、Token 隔离与 4 大流程功能开关前端单元测试。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { API_BASE_URL, APP_NAME } from '../shared/config.js';
import { DEFAULT_BRIDGE_URL, FEATURE_KEYS, MSG, hasFeature } from '../shared/protocol.js';
import {
  buildSidepanelIdleHint,
  getFirstAllowedDashboardHash,
  getVisibleDashboardNavItems,
  getVisibleFeatureSpecs,
  getWorkspaceSubtitle,
  isDashboardViewAllowed,
  isRuntimeContextValid,
  resolveLandingDashboardHash,
  safeSendRuntimeMessage,
} from '../shared/feature_gate.js';
import { buildBridgeHeaders, createBridgeClient } from '../background/bridge_client.js';
import { buildSanitizedAuthState, createAuthMessageHandlers } from '../background/auth_handlers.js';
import { buildUserFeatureOverridePayload } from '../dashboard/components/admin_panel.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');

test('buildBridgeHeaders prioritizes Authorization Bearer sessionToken over X-Ext-Token', () => {
  const hSession = buildBridgeHeaders({ sessionToken: 'ps_abc123', token: 'sp_legacy' });
  assert.equal(hSession.Authorization, 'Bearer ps_abc123');
  assert.equal(hSession['X-Ext-Token'], undefined);

  const hLegacy = buildBridgeHeaders({ token: 'sp_legacy' });
  assert.equal(hLegacy['X-Ext-Token'], 'sp_legacy');
  assert.equal(hLegacy.Authorization, undefined);
});

test('createBridgeClient sends Bearer header and preserves 403 feature_disabled payload', async () => {
  const seen = [];
  const client = createBridgeClient({
    getConfig: async () => ({ bridgeUrl: 'http://127.0.0.1:8000', sessionToken: 'ps_live_token' }),
    fetchImpl: async (url, init) => {
      seen.push({ url, headers: init.headers });
      return new Response(
        JSON.stringify({
          ok: false,
          code: 'feature_disabled',
          feature: 'ai_chat',
          error: '当前账号未开通「AI 聊天」功能',
        }),
        { status: 403, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  await assert.rejects(
    () => client.requestJson('/api/ext/v1/ai/config', { method: 'GET' }),
    (err) => {
      assert.equal(err.status, 403);
      assert.equal(err.code, 'feature_disabled');
      assert.equal(err.payload?.feature, 'ai_chat');
      return true;
    },
  );
  assert.equal(seen.length, 1);
  assert.equal(seen[0].headers.Authorization, 'Bearer ps_live_token');
});

test('auth_handlers enforces first-party sender boundary, hides tokens from content scripts, and handles 401/403', async () => {
  let stored = {
    bridgeUrl: 'http://127.0.0.1:8000',
    sessionToken: 'ps_secret_should_never_leak',
    profile: {
      user: { user_id: 'u_1', username: 'alice', display_name: 'Alice', role: 'user', tenant_id: 't_1234567890ab' },
      tenant: { tenant_id: 't_1234567890ab', name: 'Alice WS', status: 'active' },
      features: { data_capture: true, platform_publish: false, ai_chat: false, data_analytics: false },
      must_change_password: false,
    },
  };
  const broadcasts = [];
  let meCalls = 0;

  const mockRawBridge = {
    async requestJson(reqPath) {
      if (reqPath === '/api/ext/v1/auth/me') {
        meCalls += 1;
        return {
          ok: true,
          data: {
            ...stored.profile,
            features: { data_capture: true, platform_publish: true, ai_chat: false, data_analytics: false },
          },
        };
      }
      return { ok: true, data: {} };
    },
  };

  const authRt = createAuthMessageHandlers({
    bridge: mockRawBridge,
    rawBridge: mockRawBridge,
    getStoredSession: async () => ({ ...stored }),
    saveSession: async ({ sessionToken, profile, bridgeUrl }) => {
      stored = {
        bridgeUrl: bridgeUrl || stored.bridgeUrl,
        sessionToken,
        profile,
      };
    },
    clearSession: async () => {
      stored = { ...stored, sessionToken: '', profile: null };
    },
    isFirstPartyExtensionSender: (sender) => sender?.firstParty === true,
    broadcastAuthState: async (auth, reason) => {
      broadcasts.push({ auth, reason });
    },
  });

  // 1) Content script can call AUTH_GET_STATE, and NEVER receives sessionToken
  const csState = await authRt.handlers[MSG.AUTH_GET_STATE]({}, { firstParty: false });
  assert.equal(csState.authenticated, true);
  assert.equal(csState.features.data_capture, true);
  assert.equal('sessionToken' in csState, false);
  assert.equal('token' in csState, false);
  assert.equal(JSON.stringify(csState).includes('ps_secret_should_never_leak'), false);

  // 2) Content script CANNOT call AUTH_LOGIN or ADMIN_USERS_LIST
  await assert.rejects(
    () => authRt.handlers[MSG.AUTH_LOGIN]({ username: 'a', password: 'b' }, { firstParty: false }),
    (err) => err.code === 'FORBIDDEN_SENDER' && err.status === 403,
  );
  await assert.rejects(
    () => authRt.handlers[MSG.ADMIN_USERS_LIST]({}, { firstParty: false }),
    (err) => err.code === 'FORBIDDEN_SENDER' && err.status === 403,
  );

  // 2.5) AUTH_REFRESH_ME when server state is unchanged does NOT broadcast (prevents infinite refresh loop)
  const unchangedCallsBefore = broadcasts.length;
  const mockSameBridge = {
    async requestJson() {
      return { ok: true, data: stored.profile };
    },
  };
  const noLoopRt = createAuthMessageHandlers({
    bridge: mockSameBridge,
    rawBridge: mockSameBridge,
    getStoredSession: async () => ({ ...stored }),
    saveSession: async () => {},
    clearSession: async () => {},
    isFirstPartyExtensionSender: () => true,
    broadcastAuthState: async (auth, reason) => {
      broadcasts.push({ auth, reason });
    },
  });
  await noLoopRt.handlers[MSG.AUTH_REFRESH_ME]({}, { firstParty: true });
  assert.equal(broadcasts.length, unchangedCallsBefore);

  // 3) 403 feature_disabled triggers silent /auth/me refresh & broadcasts latest switches (when features changed)
  await authRt.handleBridgeError({ status: 403, code: 'feature_disabled' }, '/api/ext/v1/publications');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(meCalls, 1);
  assert.equal(broadcasts.at(-1)?.reason, 'refreshed');
  assert.equal(broadcasts.at(-1)?.auth?.features?.platform_publish, true);

  // 4) 401 clears stored session and broadcasts session_expired
  await authRt.handleBridgeError({ status: 401, code: 'unauthenticated' }, '/api/ext/v1/products');
  assert.equal(stored.sessionToken, '');
  assert.equal(broadcasts.at(-1)?.reason, 'session_expired');
  assert.equal(broadcasts.at(-1)?.auth?.authenticated, false);
});

test('4 workflow switches precisely control Dashboard navigation and route access', () => {
  const onlyCapture = buildSanitizedAuthState(
    {
      user: { user_id: 'u1', username: 'op1', role: 'user', tenant_id: 't_111111111111' },
      features: {
        [FEATURE_KEYS.DATA_CAPTURE]: true,
        [FEATURE_KEYS.PLATFORM_PUBLISH]: false,
        [FEATURE_KEYS.AI_CHAT]: false,
        [FEATURE_KEYS.DATA_ANALYTICS]: false,
      },
    },
    { hasSession: true },
  );
  assert.deepEqual(
    getVisibleDashboardNavItems(onlyCapture).map((i) => i.key),
    ['products', 'kb', 'settings'],
  );
  assert.equal(isDashboardViewAllowed('products', onlyCapture), true);
  assert.equal(isDashboardViewAllowed('kb', onlyCapture), true);
  assert.equal(isDashboardViewAllowed('publications', onlyCapture), false);
  assert.equal(isDashboardViewAllowed('chat', onlyCapture), false);
  assert.equal(isDashboardViewAllowed('ai', onlyCapture), false);
  assert.equal(isDashboardViewAllowed('profit', onlyCapture), false);
  assert.equal(isDashboardViewAllowed('admin', onlyCapture), false);

  const onlyAiAndAnalytics = buildSanitizedAuthState(
    {
      user: { user_id: 'u2', username: 'op2', role: 'user', tenant_id: 't_222222222222' },
      features: {
        [FEATURE_KEYS.DATA_CAPTURE]: false,
        [FEATURE_KEYS.PLATFORM_PUBLISH]: false,
        [FEATURE_KEYS.AI_CHAT]: true,
        [FEATURE_KEYS.DATA_ANALYTICS]: true,
      },
    },
    { hasSession: true },
  );
  assert.deepEqual(
    getVisibleDashboardNavItems(onlyAiAndAnalytics).map((i) => i.key),
    ['profit', 'chat', 'ai', 'settings'],
  );
  assert.equal(getFirstAllowedDashboardHash(onlyAiAndAnalytics), '#profit');
  assert.equal(isDashboardViewAllowed('products', onlyAiAndAnalytics), false);

  const adminState = buildSanitizedAuthState(
    {
      user: { user_id: 'u0', username: 'admin', role: 'admin', tenant_id: 'default' },
      features: {},
    },
    { hasSession: true },
  );
  assert.equal(hasFeature(adminState, FEATURE_KEYS.AI_CHAT), true);
  assert.deepEqual(
    getVisibleDashboardNavItems(adminState).map((i) => i.key),
    ['products', 'profit', 'kb', 'publications', 'chat', 'ai', 'admin', 'settings'],
  );
});

test('buildUserFeatureOverridePayload maps tri-state modes accurately', () => {
  assert.deepEqual(
    buildUserFeatureOverridePayload({
      data_capture: 'on',
      platform_publish: 'off',
      ai_chat: 'inherit',
      data_analytics: null,
    }),
    {
      data_capture: true,
      platform_publish: false,
      ai_chat: null,
      data_analytics: null,
    },
  );
});

test('new extension auth/admin UI modules follow zero-innerHTML and zero-direct-fetch security rules', () => {
  const files = [
    'shared/config.js',
    'shared/feature_gate.js',
    'background/auth_handlers.js',
    'dashboard/components/auth_gate.js',
    'dashboard/components/admin_panel.js',
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(EXT_ROOT, rel), 'utf8');
    assert.equal(/\.innerHTML\b/.test(src), false, `${rel} must not use .innerHTML`);
    assert.equal(/\bfetch\s*\(/.test(src), false, `${rel} must not call direct fetch()`);
  }
});

test('fixed API binding config and build_release.mjs lock API_BASE_URL and static host_permissions', () => {
  assert.equal(APP_NAME, 'ShopPilot 商翼工作台');
  assert.equal(DEFAULT_BRIDGE_URL, API_BASE_URL);
  assert.match(API_BASE_URL, /^https?:\/\//);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shoppilot-build-test-'));
  const outDir = path.join(tmpDir, 'ext');
  try {
    execFileSync(
      process.execPath,
      [
        path.join(EXT_ROOT, 'scripts/build_release.mjs'),
        '--api',
        'https://api.example.com:8443/',
        '--out',
        outDir,
        '--no-zip',
      ],
      { cwd: EXT_ROOT, stdio: 'pipe' },
    );

    const builtConfig = fs.readFileSync(path.join(outDir, 'shared/config.js'), 'utf8');
    assert.match(builtConfig, /export const API_BASE_URL = "https:\/\/api\.example\.com:8443";/);

    const builtManifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
    assert.equal(builtManifest.name, 'ShopPilot 商翼工作台');
    assert.equal(builtManifest.optional_host_permissions, undefined);
    assert.ok(builtManifest.host_permissions.includes('https://api.example.com/*'));
    assert.equal(builtManifest.host_permissions.includes('http://127.0.0.1/*'), false);
    assert.equal(builtManifest.host_permissions.includes('http://localhost/*'), false);
    assert.equal(fs.existsSync(path.join(outDir, 'tests')), false);
    assert.equal(fs.existsSync(path.join(outDir, 'scripts')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('safeSendRuntimeMessage handles invalidated or missing chrome.runtime without throwing', async () => {
  const prevChrome = globalThis.chrome;
  try {
    // 1) chrome is undefined
    delete globalThis.chrome;
    assert.equal(isRuntimeContextValid(), false);
    const r1 = await safeSendRuntimeMessage({ type: 'PING' });
    assert.equal(r1.ok, false);

    // 2) chrome.runtime is undefined (orphaned content script after reload)
    globalThis.chrome = {};
    assert.equal(isRuntimeContextValid(), false);
    const r2 = await safeSendRuntimeMessage({ type: 'PING' });
    assert.equal(r2.ok, false);

    // 3) chrome.runtime.id is undefined (MV3 context invalidated)
    globalThis.chrome = { runtime: { id: undefined, sendMessage: () => {} } };
    assert.equal(isRuntimeContextValid(), false);
    const r3 = await safeSendRuntimeMessage({ type: 'PING' });
    assert.equal(r3.ok, false);

    // 4) chrome.runtime.sendMessage throws synchronously
    globalThis.chrome = {
      runtime: {
        id: 'ext_id',
        sendMessage: () => {
          throw new Error('Extension context invalidated.');
        },
      },
    };
    const r4 = await safeSendRuntimeMessage({ type: 'PING' });
    assert.equal(r4.ok, false);
    assert.match(r4.error, /invalidated/i);

    // 5) normal success
    globalThis.chrome = {
      runtime: {
        id: 'ext_id',
        sendMessage: (_msg, cb) => cb({ ok: true, data: { alive: true } }),
      },
    };
    assert.equal(isRuntimeContextValid(), true);
    const r5 = await safeSendRuntimeMessage({ type: 'PING' });
    assert.deepEqual(r5, { ok: true, data: { alive: true } });
  } finally {
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('auth_handlers supports TOTP 2FA login code forwarding and first-party setup/enable/disable', async () => {
  let stored = {
    bridgeUrl: 'http://127.0.0.1:8000',
    sessionToken: 'ps_admin_tok',
    profile: {
      user: { user_id: 'u_0', username: 'admin', role: 'admin', tenant_id: 'default', totp_enabled: false },
      features: { data_capture: true, platform_publish: true, ai_chat: true, data_analytics: true },
      totp_enabled: false,
    },
  };
  const seenCalls = [];
  const mockBridge = {
    async requestJson(reqPath, opts = {}) {
      seenCalls.push({ reqPath, body: opts.body });
      if (reqPath === '/api/ext/v1/auth/login') {
        return {
          ok: true,
          data: { token: 'ps_new_tok', ...stored.profile, totp_enabled: true, user: { ...stored.profile.user, totp_enabled: true } },
        };
      }
      if (reqPath === '/api/ext/v1/auth/totp/setup') {
        return { secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/ShopPilot:admin?secret=JBSWY3DPEHPK3PXP' };
      }
      if (reqPath === '/api/ext/v1/auth/totp/enable') {
        return { ...stored.profile, totp_enabled: true, user: { ...stored.profile.user, totp_enabled: true }, recovery_codes: ['AAAA-BBBB'] };
      }
      if (reqPath === '/api/ext/v1/auth/totp/disable') {
        return { ...stored.profile, totp_enabled: false, user: { ...stored.profile.user, totp_enabled: false } };
      }
      return {};
    },
  };
  const rt = createAuthMessageHandlers({
    bridge: mockBridge,
    rawBridge: mockBridge,
    getStoredSession: async () => ({ ...stored }),
    saveSession: async ({ sessionToken, profile }) => {
      stored = { ...stored, sessionToken, profile };
    },
    clearSession: async () => {},
    isFirstPartyExtensionSender: (s) => s?.firstParty === true,
    broadcastAuthState: async () => {},
  });

  // Content script blocked from TOTP setup
  await assert.rejects(
    () => rt.handlers[MSG.AUTH_TOTP_SETUP]({}, { firstParty: false }),
    (err) => err.code === 'FORBIDDEN_SENDER',
  );

  // First-party setup -> enable -> login with totp_code -> disable
  const setupRes = await rt.handlers[MSG.AUTH_TOTP_SETUP]({}, { firstParty: true });
  assert.equal(setupRes.secret, 'JBSWY3DPEHPK3PXP');

  const enableRes = await rt.handlers[MSG.AUTH_TOTP_ENABLE]({ code: '123456' }, { firstParty: true });
  assert.equal(enableRes.auth.totp_enabled, true);
  assert.deepEqual(enableRes.recovery_codes, ['AAAA-BBBB']);

  const loginRes = await rt.handlers[MSG.AUTH_LOGIN](
    { username: 'admin', password: 'pw', totp_code: '654321' },
    { firstParty: true },
  );
  assert.equal(loginRes.totp_enabled, true);
  assert.equal(seenCalls.find((c) => c.reqPath === '/api/ext/v1/auth/login')?.body?.totp_code, '654321');

  const disableRes = await rt.handlers[MSG.AUTH_TOTP_DISABLE](
    { current_password: 'pw', code: '654321' },
    { firstParty: true },
  );
  assert.equal(disableRes.totp_enabled, false);
});

test('dashboard auth gate spans full grid and auth/admin views use valid dashboard CSS classes', () => {
  const css = fs.readFileSync(path.join(EXT_ROOT, 'dashboard/dashboard.css'), 'utf8');
  const gateBlock = css.match(/\.auth-gate-wrap\s*\{[^}]+\}/)?.[0] || '';
  assert.match(gateBlock, /grid-column:\s*1\s*\/\s*-1/);

  for (const rel of [
    'dashboard/components/auth_gate.js',
    'dashboard/components/admin_panel.js',
    'dashboard/dashboard.js',
  ]) {
    const src = fs.readFileSync(path.join(EXT_ROOT, rel), 'utf8');
    assert.equal(/\bdash-modal-mask\b/.test(src), false, `${rel} must use .dash-modal-backdrop`);
    assert.equal(/\bdash-btn\s+(?:primary|sm|danger)\b/.test(src), false, `${rel} must use .dash-btn-* modifiers`);
    assert.equal(/\bdash-page-head\b/.test(src), false, `${rel} must use .dash-page-header`);
  }
});

test('first-entry routing redirects disallowed or unknown hashes and hides unallocated features from members', () => {
  const analyticsOnly = buildSanitizedAuthState(
    {
      user: { user_id: 'u_analyst', username: 'analyst_demo', role: 'user', tenant_id: 't_aaaa1111bbbb' },
      features: {
        [FEATURE_KEYS.DATA_CAPTURE]: false,
        [FEATURE_KEYS.PLATFORM_PUBLISH]: false,
        [FEATURE_KEYS.AI_CHAT]: false,
        [FEATURE_KEYS.DATA_ANALYTICS]: true,
      },
    },
    { hasSession: true },
  );

  // 1) Initial entry with empty, #products, #admin, or unknown hash auto-lands on #profit (never a locked/unsupported page)
  assert.equal(resolveLandingDashboardHash('products', '', analyticsOnly), '#profit');
  assert.equal(resolveLandingDashboardHash('products', '#products', analyticsOnly), '#profit');
  assert.equal(resolveLandingDashboardHash('admin', '#admin', analyticsOnly), '#profit');
  assert.equal(resolveLandingDashboardHash('__unknown__', '#bogus', analyticsOnly), '#profit');
  assert.equal(isDashboardViewAllowed('__unknown__', analyticsOnly), false);
  assert.equal(resolveLandingDashboardHash('profit', '#profit', analyticsOnly), '');
  assert.equal(resolveLandingDashboardHash('settings', '#settings', analyticsOnly), '');

  // 2) Zero-feature member safely lands on #settings
  const zeroFeatures = buildSanitizedAuthState(
    {
      user: { user_id: 'u_zero', username: 'zero', role: 'user', tenant_id: 't_000000000000' },
      features: {
        [FEATURE_KEYS.DATA_CAPTURE]: false,
        [FEATURE_KEYS.PLATFORM_PUBLISH]: false,
        [FEATURE_KEYS.AI_CHAT]: false,
        [FEATURE_KEYS.DATA_ANALYTICS]: false,
      },
    },
    { hasSession: true },
  );
  assert.equal(resolveLandingDashboardHash('products', '#products', zeroFeatures), '#settings');
  assert.deepEqual(getVisibleFeatureSpecs(zeroFeatures), []);

  // 3) Member only sees their enabled features (no disabled feature pills, subtitles, or sidepanel hints)
  assert.deepEqual(
    analyticsOnly.feature_catalog.map((s) => s.key),
    [FEATURE_KEYS.DATA_ANALYTICS],
  );
  assert.deepEqual(
    getVisibleFeatureSpecs(analyticsOnly).map((s) => s.key),
    [FEATURE_KEYS.DATA_ANALYTICS],
  );
  const subtitle = getWorkspaceSubtitle(analyticsOnly);
  assert.match(subtitle, /经营利润/);
  assert.doesNotMatch(subtitle, /发布|PDD|千牛|京东/);

  const idleHint = buildSidepanelIdleHint(analyticsOnly);
  assert.match(idleHint, /推广|订单|售后/);
  assert.doesNotMatch(idleHint, /淘宝\/天猫商品页|小红书|抖音|发布页|素材空间/);

  // 4) Admin keeps full catalog & publish subtitle; unauthenticated state exposes no catalog
  const adminState = buildSanitizedAuthState(
    {
      user: { user_id: 'u_admin', username: 'admin', role: 'admin', tenant_id: 'default' },
      features: {
        [FEATURE_KEYS.DATA_CAPTURE]: true,
        [FEATURE_KEYS.PLATFORM_PUBLISH]: true,
        [FEATURE_KEYS.AI_CHAT]: true,
        [FEATURE_KEYS.DATA_ANALYTICS]: true,
      },
    },
    { hasSession: true },
  );
  assert.equal(getVisibleFeatureSpecs(adminState).length, 4);
  assert.match(getWorkspaceSubtitle(adminState), /人工确认发布/);

  const loggedOut = buildSanitizedAuthState(null, { hasSession: false });
  assert.deepEqual(loggedOut.feature_catalog, []);

  // 5) Install hook and sidepanel entry points must not hardcode #products
  const swSrc = fs.readFileSync(path.join(EXT_ROOT, 'background/service_worker.js'), 'utf8');
  assert.equal(swSrc.includes("openDashboardTab('#products')"), false);
});
