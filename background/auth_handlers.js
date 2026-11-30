/**
 * Background Service Worker 多租户认证与管理员功能开关消息处理器。
 *
 * 安全红线（AGENTS.md）：
 * 1. authSessionToken 仅存于 chrome.storage.local 并由 SW 附着至 Authorization: Bearer 请求头；
 * 2. 严禁通过 AUTH_GET_STATE 或任何消息把 sessionToken / bridgeToken 暴露给 Content Script 或第三方网页 DOM；
 * 3. 登录、邀请码注册、登出、改密与全部 ADMIN_* 操作仅允许一等扩展页面（Dashboard / Sidepanel）调用。
 */

import { API_ENDPOINTS, DEFAULT_FEATURE_CATALOG, MSG } from '../shared/protocol.js';

export function buildSanitizedAuthState(profile, { hasSession = false, bridgeUrl = '' } = {}) {
  if (!hasSession || !profile || !profile.user) {
    return {
      authenticated: false,
      user: null,
      tenant: null,
      features: {},
      feature_catalog: [],
      must_change_password: false,
      totp_enabled: false,
      bridgeUrl: bridgeUrl || '',
    };
  }
  const role = String(profile.user.role || 'user');
  const features = { ...(profile.features || {}) };
  const rawCatalog = Array.isArray(profile.feature_catalog)
    ? profile.feature_catalog
    : DEFAULT_FEATURE_CATALOG;
  const visibleCatalog =
    role === 'admin'
      ? rawCatalog.length > 0
        ? rawCatalog
        : DEFAULT_FEATURE_CATALOG
      : rawCatalog.filter((spec) => spec && features[spec.key] === true);
  const totpEnabled = Boolean(profile.totp_enabled || profile.user.totp_enabled);
  return {
    authenticated: true,
    user: {
      user_id: String(profile.user.user_id || ''),
      username: String(profile.user.username || ''),
      display_name: String(profile.user.display_name || profile.user.username || ''),
      role,
      status: String(profile.user.status || 'active'),
      tenant_id: String(profile.user.tenant_id || ''),
      must_change_password: Boolean(profile.must_change_password || profile.user.must_change_password),
      totp_enabled: totpEnabled,
    },
    tenant: profile.tenant
      ? {
          tenant_id: String(profile.tenant.tenant_id || ''),
          name: String(profile.tenant.name || ''),
          status: String(profile.tenant.status || 'active'),
        }
      : null,
    features,
    feature_catalog: visibleCatalog,
    must_change_password: Boolean(profile.must_change_password || profile.user.must_change_password),
    totp_enabled: totpEnabled,
    bridgeUrl: bridgeUrl || '',
  };
}

export function createAuthMessageHandlers({
  bridge,
  rawBridge,
  getStoredSession,
  saveSession,
  clearSession,
  isFirstPartyExtensionSender,
  broadcastAuthState,
}) {
  function assertFirstParty(sender, label = '此操作') {
    if (!isFirstPartyExtensionSender(sender)) {
      const err = new Error(`仅允许在扩展工作台或侧边栏执行${label}`);
      err.code = 'FORBIDDEN_SENDER';
      err.status = 403;
      throw err;
    }
  }

  let refreshInFlight = null;

  function authFingerprint(sanitized) {
    return JSON.stringify({
      a: Boolean(sanitized?.authenticated),
      u: sanitized?.user?.user_id || '',
      t: sanitized?.user?.tenant_id || '',
      r: sanitized?.user?.role || '',
      m: Boolean(sanitized?.must_change_password),
      t2: Boolean(sanitized?.totp_enabled),
      f: sanitized?.features || {},
    });
  }

  async function refreshMe({ broadcast = true } = {}) {
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = (async () => {
      const stored = await getStoredSession();
      const prevSanitized = buildSanitizedAuthState(stored.profile, {
        hasSession: Boolean(stored.sessionToken),
        bridgeUrl: stored.bridgeUrl,
      });
      if (!stored.sessionToken) {
        const empty = buildSanitizedAuthState(null, { hasSession: false, bridgeUrl: stored.bridgeUrl });
        // 仅在状态发生变化时广播，避免 Sidepanel/Dashboard 触发 AUTH_REFRESH_ME <-> AUTH_STATE_CHANGED 死循环
        if (broadcast && authFingerprint(prevSanitized) !== authFingerprint(empty)) {
          await broadcastAuthState(empty, 'unauthenticated');
        }
        return empty;
      }
      try {
        const res = await rawBridge.requestJson(API_ENDPOINTS.authMe, { method: 'GET' });
        const data = res && typeof res === 'object' && res.ok === true && 'data' in res ? res.data : res;
        await saveSession({ sessionToken: stored.sessionToken, profile: data });
        const sanitized = buildSanitizedAuthState(data, {
          hasSession: true,
          bridgeUrl: stored.bridgeUrl,
        });
        if (broadcast && authFingerprint(prevSanitized) !== authFingerprint(sanitized)) {
          await broadcastAuthState(sanitized, 'refreshed');
        }
        return sanitized;
      } catch (err) {
        if (err?.status === 401) {
          await clearSession();
          const empty = buildSanitizedAuthState(null, { hasSession: false, bridgeUrl: stored.bridgeUrl });
          if (broadcast) await broadcastAuthState(empty, 'session_expired');
          return empty;
        }
        // 网络暂时离线时回退本地缓存状态，避免误清登录态
        return prevSanitized;
      }
    })();
    try {
      return await refreshInFlight;
    } finally {
      refreshInFlight = null;
    }
  }

  async function handleBridgeError(err, path = '') {
    const isPublicAuth =
      path === API_ENDPOINTS.authLogin || path === API_ENDPOINTS.authRegister || path === API_ENDPOINTS.health;
    if (err?.status === 401 && !isPublicAuth) {
      const stored = await getStoredSession();
      if (stored.sessionToken) {
        await clearSession();
        const empty = buildSanitizedAuthState(null, { hasSession: false, bridgeUrl: stored.bridgeUrl });
        await broadcastAuthState(empty, 'session_expired');
      }
      return;
    }
    if (err?.status === 403 && (err?.code === 'feature_disabled' || err?.code === 'password_change_required')) {
      void refreshMe({ broadcast: true }).catch(() => {});
    }
  }

  const handlers = {
    async [MSG.AUTH_GET_STATE]() {
      const stored = await getStoredSession();
      return buildSanitizedAuthState(stored.profile, {
        hasSession: Boolean(stored.sessionToken),
        bridgeUrl: stored.bridgeUrl,
      });
    },

    async [MSG.AUTH_REFRESH_ME](_payload, sender) {
      assertFirstParty(sender, '刷新登录态');
      return refreshMe({ broadcast: true });
    },

    async [MSG.AUTH_LOGIN](payload = {}, sender) {
      assertFirstParty(sender, '账号登录');
      const res = await rawBridge.requestJson(API_ENDPOINTS.authLogin, {
        method: 'POST',
        body: {
          username: String(payload.username || '').trim(),
          password: String(payload.password || ''),
          totp_code: String(payload.totp_code || payload.code || '').trim(),
          client_type: 'extension',
        },
        overrides: { sessionToken: '', bridgeToken: '' },
      });
      const data = res && typeof res === 'object' && res.ok === true && 'data' in res ? res.data : res;
      const { token, ...profile } = data || {};
      if (!token) {
        throw new Error('服务端未返回会话令牌');
      }
      await saveSession({
        sessionToken: token,
        profile,
      });
      const stored = await getStoredSession();
      const sanitized = buildSanitizedAuthState(profile, {
        hasSession: true,
        bridgeUrl: stored.bridgeUrl,
      });
      await broadcastAuthState(sanitized, 'logged_in');
      return sanitized;
    },

    async [MSG.AUTH_REGISTER](payload = {}, sender) {
      assertFirstParty(sender, '邀请码注册');
      const res = await rawBridge.requestJson(API_ENDPOINTS.authRegister, {
        method: 'POST',
        body: {
          username: String(payload.username || '').trim(),
          password: String(payload.password || ''),
          invite_code: String(payload.invite_code || '').trim(),
          display_name: String(payload.display_name || '').trim(),
          client_type: 'extension',
        },
        overrides: { sessionToken: '', bridgeToken: '' },
      });
      const data = res && typeof res === 'object' && res.ok === true && 'data' in res ? res.data : res;
      const { token, ...profile } = data || {};
      if (!token) {
        throw new Error('服务端未返回会话令牌');
      }
      await saveSession({
        sessionToken: token,
        profile,
      });
      const stored = await getStoredSession();
      const sanitized = buildSanitizedAuthState(profile, {
        hasSession: true,
        bridgeUrl: stored.bridgeUrl,
      });
      await broadcastAuthState(sanitized, 'registered');
      return sanitized;
    },

    async [MSG.AUTH_LOGOUT](_payload, sender) {
      assertFirstParty(sender, '退出登录');
      try {
        await rawBridge.requestJson(API_ENDPOINTS.authLogout, { method: 'POST', body: {} });
      } catch {
        // 即使网络离线也强制清理本地会话
      }
      await clearSession();
      const stored = await getStoredSession();
      const empty = buildSanitizedAuthState(null, { hasSession: false, bridgeUrl: stored.bridgeUrl });
      await broadcastAuthState(empty, 'logged_out');
      return empty;
    },

    async [MSG.AUTH_CHANGE_PASSWORD](payload = {}, sender) {
      assertFirstParty(sender, '修改密码');
      const data = await bridge.requestJson(API_ENDPOINTS.authPassword, {
        method: 'POST',
        body: {
          current_password: String(payload.current_password || ''),
          new_password: String(payload.new_password || ''),
        },
      });
      const stored = await getStoredSession();
      await saveSession({ sessionToken: stored.sessionToken, profile: data });
      const sanitized = buildSanitizedAuthState(data, {
        hasSession: true,
        bridgeUrl: stored.bridgeUrl,
      });
      await broadcastAuthState(sanitized, 'password_changed');
      return sanitized;
    },

    async [MSG.AUTH_ROTATE_DIFY_TOKEN](_payload, sender) {
      assertFirstParty(sender, '轮换 Dify 回调令牌');
      return bridge.requestJson(API_ENDPOINTS.authRotateDifyToken, { method: 'POST', body: {} });
    },

    async [MSG.AUTH_TOTP_SETUP](_payload, sender) {
      assertFirstParty(sender, '初始化两步验证');
      return bridge.requestJson(API_ENDPOINTS.authTotpSetup, { method: 'POST', body: {} });
    },

    async [MSG.AUTH_TOTP_ENABLE](payload = {}, sender) {
      assertFirstParty(sender, '启用两步验证');
      const data = await bridge.requestJson(API_ENDPOINTS.authTotpEnable, {
        method: 'POST',
        body: { code: String(payload.code || payload.totp_code || '').trim() },
      });
      const { recovery_codes: recoveryCodes = [], ...profile } = data || {};
      const stored = await getStoredSession();
      await saveSession({ sessionToken: stored.sessionToken, profile });
      const sanitized = buildSanitizedAuthState(profile, {
        hasSession: true,
        bridgeUrl: stored.bridgeUrl,
      });
      await broadcastAuthState(sanitized, 'totp_changed');
      return { auth: sanitized, recovery_codes: recoveryCodes };
    },

    async [MSG.AUTH_TOTP_DISABLE](payload = {}, sender) {
      assertFirstParty(sender, '关闭两步验证');
      const data = await bridge.requestJson(API_ENDPOINTS.authTotpDisable, {
        method: 'POST',
        body: {
          current_password: String(payload.current_password || ''),
          code: String(payload.code || payload.totp_code || '').trim(),
        },
      });
      const stored = await getStoredSession();
      await saveSession({ sessionToken: stored.sessionToken, profile: data });
      const sanitized = buildSanitizedAuthState(data, {
        hasSession: true,
        bridgeUrl: stored.bridgeUrl,
      });
      await broadcastAuthState(sanitized, 'totp_changed');
      return sanitized;
    },

    // ---- 管理员端点 ----

    async [MSG.ADMIN_USERS_LIST](_payload, sender) {
      assertFirstParty(sender, '查看用户列表');
      return bridge.requestJson(API_ENDPOINTS.adminUsers, { method: 'GET' });
    },

    async [MSG.ADMIN_USER_CREATE](payload = {}, sender) {
      assertFirstParty(sender, '创建用户');
      return bridge.requestJson(API_ENDPOINTS.adminUsers, {
        method: 'POST',
        body: {
          username: String(payload.username || '').trim(),
          password: String(payload.password || ''),
          display_name: String(payload.display_name || '').trim(),
          role: String(payload.role || 'user'),
          feature_overrides: payload.feature_overrides || {},
          must_change_password: payload.must_change_password !== false,
        },
      });
    },

    async [MSG.ADMIN_USER_UPDATE](payload = {}, sender) {
      assertFirstParty(sender, '更新用户');
      const body = {};
      if ('display_name' in payload) body.display_name = payload.display_name;
      if ('role' in payload) body.role = payload.role;
      if ('status' in payload) body.status = payload.status;
      return bridge.requestJson(API_ENDPOINTS.adminUserDetail(payload.userId || payload.user_id), {
        method: 'PATCH',
        body,
      });
    },

    async [MSG.ADMIN_USER_RESET_PASSWORD](payload = {}, sender) {
      assertFirstParty(sender, '重置用户密码');
      return bridge.requestJson(API_ENDPOINTS.adminUserPassword(payload.userId || payload.user_id), {
        method: 'POST',
        body: {
          new_password: String(payload.new_password || ''),
          must_change_password: payload.must_change_password !== false,
        },
      });
    },

    async [MSG.ADMIN_USER_REVOKE_SESSIONS](payload = {}, sender) {
      assertFirstParty(sender, '吊销用户会话');
      return bridge.requestJson(API_ENDPOINTS.adminUserRevokeSessions(payload.userId || payload.user_id), {
        method: 'POST',
        body: {},
      });
    },

    async [MSG.ADMIN_USER_FEATURES_GET](payload = {}, sender) {
      assertFirstParty(sender, '读取用户功能开关');
      return bridge.requestJson(API_ENDPOINTS.adminUserFeatures(payload.userId || payload.user_id), {
        method: 'GET',
      });
    },

    async [MSG.ADMIN_USER_FEATURES_SET](payload = {}, sender) {
      assertFirstParty(sender, '更新用户功能开关');
      return bridge.requestJson(API_ENDPOINTS.adminUserFeatures(payload.userId || payload.user_id), {
        method: 'PUT',
        body: { overrides: payload.overrides || {} },
      });
    },

    async [MSG.ADMIN_FEATURE_DEFAULTS_GET](_payload, sender) {
      assertFirstParty(sender, '读取默认功能模板');
      return bridge.requestJson(API_ENDPOINTS.adminFeatureDefaults, { method: 'GET' });
    },

    async [MSG.ADMIN_FEATURE_DEFAULTS_SET](payload = {}, sender) {
      assertFirstParty(sender, '保存默认功能模板');
      return bridge.requestJson(API_ENDPOINTS.adminFeatureDefaults, {
        method: 'PUT',
        body: { defaults: payload.defaults || payload },
      });
    },

    async [MSG.ADMIN_INVITES_LIST](_payload, sender) {
      assertFirstParty(sender, '查看邀请码');
      return bridge.requestJson(API_ENDPOINTS.adminInvites, { method: 'GET' });
    },

    async [MSG.ADMIN_INVITE_CREATE](payload = {}, sender) {
      assertFirstParty(sender, '生成邀请码');
      return bridge.requestJson(API_ENDPOINTS.adminInvites, {
        method: 'POST',
        body: {
          note: String(payload.note || ''),
          max_uses: Number(payload.max_uses || 1),
          expires_days: payload.expires_days ?? 7,
          preset_features: payload.preset_features || {},
        },
      });
    },

    async [MSG.ADMIN_INVITE_REVOKE](payload = {}, sender) {
      assertFirstParty(sender, '作废邀请码');
      return bridge.requestJson(API_ENDPOINTS.adminInviteRevoke(payload.inviteId || payload.invite_id), {
        method: 'POST',
        body: {},
      });
    },

    async [MSG.ADMIN_AUDIT_LOGS_LIST](payload = {}, sender) {
      assertFirstParty(sender, '查看审计日志');
      return bridge.requestJson(API_ENDPOINTS.adminAuditLogs, {
        method: 'GET',
        query: { limit: payload.limit || 100 },
      });
    },
  };

  return { handlers, refreshMe, handleBridgeError };
}
