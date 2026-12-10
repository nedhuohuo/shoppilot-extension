/**
 * 管理员专属「用户与权限管理」工作台（Dashboard #admin）。
 *
 * 支持：
 * 1. 用户列表、创建用户、启用/禁用、角色调整、重置密码与强制踢下线；
 * 2. 单用户 4 大流程功能开关（数据抓取 / 平台发布 / AI 聊天 / 数据分析）独立配置，支持「跟随系统默认 / 强制开启 / 强制关闭」；
 * 3. 邀请码生成（附带 4 开关初始预设）、一键复制与作废；
 * 4. 系统默认 4 开关模板配置与操作审计日志查看。
 */

import { clearNode, el, withScrollPreservation } from '../../shared/dom_primitives.js';
import { DEFAULT_FEATURE_CATALOG, MSG } from '../../shared/protocol.js';

function shortSwitchBadgeLabel(key) {
  switch (key) {
    case 'data_capture':
      return '抓';
    case 'platform_publish':
      return '发';
    case 'ai_chat':
      return 'AI';
    case 'data_analytics':
      return '析';
    default:
      return key;
  }
}

export function buildUserFeatureOverridePayload(draftModes) {
  const overrides = {};
  for (const [key, mode] of Object.entries(draftModes || {})) {
    if (mode === 'inherit' || mode === null || mode === undefined) {
      overrides[key] = null;
    } else if (mode === 'on' || mode === true) {
      overrides[key] = true;
    } else if (mode === 'off' || mode === false) {
      overrides[key] = false;
    }
  }
  return overrides;
}

export function renderAdminPanel({ swOrThrow, currentUser, onNotice }) {
  const host = el('div', { className: 'admin-panel' });
  const local = {
    tab: 'users', // 'users' | 'invites' | 'defaults' | 'audit'
    loading: true,
    error: '',
    notice: null, // { tone: 'ok' | 'err', text: string }
    users: [],
    catalog: DEFAULT_FEATURE_CATALOG,
    systemDefaults: {},
    selectedUserId: '',
    featureDraft: {}, // feature_key -> 'inherit' | 'on' | 'off'
    savingFeatures: false,
    busyAction: '', // 防连点锁：create_user | toggle_status:<id> | revoke_sessions:<id> | reset_password | create_invite | revoke_invite:<id> | save_defaults
    confirmAction: '', // 高危操作内联二次确认：disable_user:<id> | revoke_sessions:<id> | revoke_invite:<id>
    userSearch: '',
    createModalOpen: false,
    createModalError: '',
    createPwdVisible: false,
    createDraft: {
      username: '',
      display_name: '',
      password: '',
      role: 'user',
      must_change_password: true,
      overrides: {}, // key -> 'inherit' | 'on' | 'off'
    },
    resetPwdUser: null, // { user_id, username }
    resetPwdDraft: '',
    resetPwdVisible: false,
    resetModalError: '',
    invites: [],
    inviteDraft: {
      note: '',
      max_uses: 1,
      expires_days: 7,
      presets: {}, // key -> 'inherit' | 'on' | 'off'
    },
    defaultsDraft: {},
    auditLogs: [],
  };

  function notify(tone, text) {
    local.notice = text ? { tone, text } : null;
    draw();
    onNotice?.(tone, text);
  }

  function syncSelectedUserDraft() {
    const selected = local.users.find((u) => u.user_id === local.selectedUserId) || local.users[0] || null;
    if (!selected) {
      local.selectedUserId = '';
      local.featureDraft = {};
      return;
    }
    local.selectedUserId = selected.user_id;
    const draft = {};
    for (const spec of local.catalog) {
      const ov = selected.feature_overrides?.[spec.key];
      if (ov === true) draft[spec.key] = 'on';
      else if (ov === false) draft[spec.key] = 'off';
      else draft[spec.key] = 'inherit';
    }
    local.featureDraft = draft;
  }

  async function loadAll() {
    local.loading = true;
    local.error = '';
    draw();
    try {
      const [usersRes, invRes, auditRes] = await Promise.all([
        swOrThrow(MSG.ADMIN_USERS_LIST),
        swOrThrow(MSG.ADMIN_INVITES_LIST),
        swOrThrow(MSG.ADMIN_AUDIT_LOGS_LIST, { limit: 80 }),
      ]);
      local.users = Array.isArray(usersRes?.users) ? usersRes.users : [];
      local.catalog =
        Array.isArray(usersRes?.feature_catalog) && usersRes.feature_catalog.length
          ? usersRes.feature_catalog
          : DEFAULT_FEATURE_CATALOG;
      local.systemDefaults = { ...(usersRes?.system_defaults || {}) };
      local.defaultsDraft = { ...local.systemDefaults };
      local.invites = Array.isArray(invRes?.invites) ? invRes.invites : [];
      local.auditLogs = Array.isArray(auditRes?.logs) ? auditRes.logs : [];
      syncSelectedUserDraft();
    } catch (err) {
      local.error = err?.message || '加载权限管理数据失败';
    } finally {
      local.loading = false;
      draw();
    }
  }

  async function saveSelectedUserFeatures() {
    const user = local.users.find((u) => u.user_id === local.selectedUserId);
    if (!user) return;
    local.savingFeatures = true;
    draw();
    try {
      const overrides = buildUserFeatureOverridePayload(local.featureDraft);
      await swOrThrow(MSG.ADMIN_USER_FEATURES_SET, {
        userId: user.user_id,
        overrides,
      });
      notify('ok', `已更新用户「${user.username}」的 4 大流程功能开关（实时生效）`);
      await loadAll();
    } catch (err) {
      notify('err', err?.message || '保存功能开关失败');
    } finally {
      local.savingFeatures = false;
      draw();
    }
  }

  async function handleCreateUser(evt) {
    evt.preventDefault();
    if (local.busyAction) return;
    const d = local.createDraft;
    if (!d.username.trim() || !d.password) {
      local.createModalError = '请填写用户名和初始密码';
      draw();
      return;
    }
    if (d.password.length < 8) {
      local.createModalError = '初始密码至少 8 位';
      draw();
      return;
    }
    const feature_overrides = {};
    for (const [k, mode] of Object.entries(d.overrides || {})) {
      if (mode === 'on') feature_overrides[k] = true;
      else if (mode === 'off') feature_overrides[k] = false;
    }
    local.busyAction = 'create_user';
    local.createModalError = '';
    draw();
    try {
      const created = await swOrThrow(MSG.ADMIN_USER_CREATE, {
        username: d.username.trim(),
        display_name: d.display_name.trim(),
        password: d.password,
        role: d.role,
        must_change_password: d.must_change_password,
        feature_overrides,
      });
      local.createModalOpen = false;
      local.createModalError = '';
      local.createPwdVisible = false;
      local.createDraft = {
        username: '',
        display_name: '',
        password: '',
        role: 'user',
        must_change_password: true,
        overrides: {},
      };
      local.selectedUserId = created?.user_id || '';
      local.busyAction = '';
      notify('ok', `已创建账号「${created.username}」并分配独立租户空间 ${created.tenant_id}`);
      await loadAll();
    } catch (err) {
      local.createModalError = err?.message || '创建用户失败';
    } finally {
      local.busyAction = '';
      draw();
    }
  }

  async function handleToggleUserStatus(user) {
    if (local.busyAction) return;
    const nextStatus = user.status === 'active' ? 'disabled' : 'active';
    local.busyAction = `toggle_status:${user.user_id}`;
    local.confirmAction = '';
    draw();
    try {
      await swOrThrow(MSG.ADMIN_USER_UPDATE, { userId: user.user_id, status: nextStatus });
      local.busyAction = '';
      notify(
        'ok',
        nextStatus === 'disabled'
          ? `已禁用账号「${user.username}」并立即吊销全部登录会话`
          : `已重新启用账号「${user.username}」`,
      );
      await loadAll();
    } catch (err) {
      notify('err', err?.message || '更新账号状态失败');
    } finally {
      local.busyAction = '';
      draw();
    }
  }

  async function handleRevokeSessions(user) {
    if (local.busyAction) return;
    local.busyAction = `revoke_sessions:${user.user_id}`;
    local.confirmAction = '';
    draw();
    try {
      const res = await swOrThrow(MSG.ADMIN_USER_REVOKE_SESSIONS, { userId: user.user_id });
      local.busyAction = '';
      notify('ok', `已踢出「${user.username}」的 ${res?.revoked_sessions ?? 0} 个活跃会话`);
      await loadAll();
    } catch (err) {
      notify('err', err?.message || '吊销会话失败');
    } finally {
      local.busyAction = '';
      draw();
    }
  }

  async function handleResetPasswordSubmit(evt) {
    evt.preventDefault();
    if (local.busyAction) return;
    if (!local.resetPwdUser || local.resetPwdDraft.length < 8) {
      local.resetModalError = '新密码至少 8 位';
      draw();
      return;
    }
    const targetUser = local.resetPwdUser;
    local.busyAction = 'reset_password';
    local.resetModalError = '';
    draw();
    try {
      await swOrThrow(MSG.ADMIN_USER_RESET_PASSWORD, {
        userId: targetUser.user_id,
        new_password: local.resetPwdDraft,
        must_change_password: true,
      });
      local.resetPwdUser = null;
      local.resetPwdDraft = '';
      local.resetPwdVisible = false;
      local.resetModalError = '';
      local.busyAction = '';
      notify('ok', `已重置「${targetUser.username}」的密码并强制下线`);
      await loadAll();
    } catch (err) {
      local.resetModalError = err?.message || '重置密码失败';
    } finally {
      local.busyAction = '';
      draw();
    }
  }

  async function handleCreateInvite(evt) {
    evt.preventDefault();
    if (local.busyAction) return;
    const preset_features = {};
    for (const [k, mode] of Object.entries(local.inviteDraft.presets || {})) {
      if (mode === 'on') preset_features[k] = true;
      else if (mode === 'off') preset_features[k] = false;
    }
    local.busyAction = 'create_invite';
    draw();
    try {
      const created = await swOrThrow(MSG.ADMIN_INVITE_CREATE, {
        note: local.inviteDraft.note.trim(),
        max_uses: Number(local.inviteDraft.max_uses || 1),
        expires_days: Number(local.inviteDraft.expires_days || 7),
        preset_features,
      });
      local.inviteDraft = { note: '', max_uses: 1, expires_days: 7, presets: {} };
      local.busyAction = '';
      if (navigator.clipboard?.writeText && created?.code) {
        await navigator.clipboard.writeText(created.code).catch(() => {});
        notify('ok', `已生成并复制邀请码：${created.code}`);
      } else {
        notify('ok', `已生成邀请码：${created?.code || ''}`);
      }
      await loadAll();
    } catch (err) {
      notify('err', err?.message || '生成邀请码失败');
    } finally {
      local.busyAction = '';
      draw();
    }
  }

  async function handleRevokeInvite(inv) {
    if (local.busyAction) return;
    local.busyAction = `revoke_invite:${inv.invite_id}`;
    local.confirmAction = '';
    draw();
    try {
      await swOrThrow(MSG.ADMIN_INVITE_REVOKE, { inviteId: inv.invite_id });
      local.busyAction = '';
      notify('ok', `已作废邀请码 ${inv.code}`);
      await loadAll();
    } catch (err) {
      notify('err', err?.message || '作废邀请码失败');
    } finally {
      local.busyAction = '';
      draw();
    }
  }

  async function handleSaveSystemDefaults() {
    if (local.busyAction) return;
    local.busyAction = 'save_defaults';
    draw();
    try {
      await swOrThrow(MSG.ADMIN_FEATURE_DEFAULTS_SET, { defaults: local.defaultsDraft });
      local.busyAction = '';
      notify('ok', '已更新新用户系统默认 4 开关模板');
      await loadAll();
    } catch (err) {
      notify('err', err?.message || '保存默认模板失败');
    } finally {
      local.busyAction = '';
      draw();
    }
  }

  function renderThreeStateSelector(currentMode, onSelect, { disabled = false } = {}) {
    const opts = [
      { value: 'inherit', label: '跟随默认' },
      { value: 'on', label: '单独开启' },
      { value: 'off', label: '单独关闭' },
    ];
    return el(
      'div',
      { className: 'admin-tri-group' },
      ...opts.map((opt) =>
        el(
          'button',
          {
            type: 'button',
            disabled,
            className: `admin-tri-btn ${currentMode === opt.value ? `is-active mode-${opt.value}` : ''}`,
            onClick: () => onSelect(opt.value),
          },
          opt.label,
        ),
      ),
    );
  }

  function renderUsersTab() {
    const q = local.userSearch.trim().toLowerCase();
    const selected = local.users.find((u) => u.user_id === local.selectedUserId) || null;
    const isSelf = selected && selected.user_id === currentUser?.user_id;

    const listEl = el('div', { className: 'admin-user-list' });
    const renderUserList = () => {
      const kw = String(local.userSearch || '').trim().toLowerCase();
      const rows = local.users.filter((u) => {
        if (!kw) return true;
        return (
          String(u.username || '').toLowerCase().includes(kw) ||
          String(u.display_name || '').toLowerCase().includes(kw) ||
          String(u.tenant_id || '').toLowerCase().includes(kw)
        );
      });
      clearNode(listEl);
      if (!rows.length) {
        listEl.append(el('div', { className: 'dash-empty' }, '未找到匹配用户'));
        return;
      }
      for (const u of rows) {
        const active = u.user_id === local.selectedUserId;
        listEl.append(
          el(
            'button',
            {
              type: 'button',
              className: `admin-user-row ${active ? 'is-selected' : ''}`,
              onClick: () => {
                local.selectedUserId = u.user_id;
                local.confirmAction = '';
                syncSelectedUserDraft();
                draw();
              },
            },
            el(
              'div',
              { className: 'admin-user-row-top' },
              el('strong', null, u.display_name || u.username),
              el('span', { className: 'dash-muted dash-mono' }, `@${u.username}`),
              el(
                'span',
                { className: `admin-pill ${u.role === 'admin' ? 'accent' : ''}` },
                u.role === 'admin' ? '管理员' : '普通用户',
              ),
              el(
                'span',
                { className: `admin-pill ${u.status === 'active' ? 'ok' : 'err'}` },
                u.status === 'active' ? '正常' : '已禁用',
              ),
            ),
            el(
              'div',
              { className: 'admin-user-row-meta' },
              el('span', { className: 'dash-muted dash-mono' }, `租户: ${u.tenant_id}`),
              el(
                'div',
                { className: 'admin-mini-switches' },
                ...local.catalog.map((spec) =>
                  el(
                    'span',
                    {
                      className: `admin-mini-pill ${u.features?.[spec.key] ? 'on' : 'off'}`,
                      title: `${spec.label}：${u.features?.[spec.key] ? '开启' : '关闭'}`,
                    },
                    shortSwitchBadgeLabel(spec.key),
                  ),
                ),
              ),
            ),
          ),
        );
      }
    };
    renderUserList();

    return el(
      'div',
      { className: 'admin-users-layout' },
      el(
        'section',
        { className: 'admin-card admin-user-list-card' },
        el(
          'div',
          { className: 'admin-toolbar' },
          el('input', {
            type: 'text',
            className: 'dash-input',
            placeholder: '搜索用户名 / 显示名 / 租户 ID',
            value: local.userSearch,
            onInput: (e) => {
              local.userSearch = e.target.value;
              renderUserList();
            },
          }),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-primary',
              disabled: Boolean(local.busyAction),
              onClick: () => {
                local.createModalOpen = true;
                local.createModalError = '';
                local.createPwdVisible = false;
                draw();
              },
            },
            '＋ 新建用户',
          ),
        ),
        listEl,
      ),
      selected
        ? el(
            'section',
            { className: 'admin-card admin-user-detail-card' },
            el(
              'div',
              { className: 'admin-detail-head' },
              el(
                'div',
                null,
                el('h2', { className: 'dash-card-heading', style: { marginBottom: '4px' } }, `${selected.display_name || selected.username}（@${selected.username}）`),
                el(
                  'div',
                  { className: 'dash-muted dash-mono' },
                  `独立租户：${selected.tenant_id} · 活跃会话：${selected.active_sessions || 0} · 最近登录：${selected.last_login_at || '从未登录'}`,
                ),
              ),
              el(
                'div',
                { className: 'admin-detail-actions' },
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'dash-btn dash-btn-sm',
                    disabled: Boolean(local.busyAction),
                    onClick: () => {
                      local.resetPwdUser = { user_id: selected.user_id, username: selected.username };
                      local.resetPwdDraft = '';
                      local.resetPwdVisible = false;
                      local.resetModalError = '';
                      draw();
                    },
                  },
                  '重置密码',
                ),
                (() => {
                  const kickKey = `revoke_sessions:${selected.user_id}`;
                  const isKicking = local.busyAction === kickKey;
                  if (local.confirmAction === kickKey) {
                    return el(
                      'div',
                      { style: 'display:inline-flex;gap:6px;align-items:center' },
                      el(
                        'button',
                        {
                          type: 'button',
                          className: 'dash-btn dash-btn-sm dash-btn-danger',
                          disabled: Boolean(local.busyAction),
                          onClick: () => void handleRevokeSessions(selected),
                        },
                        isKicking ? '踢出中...' : '确认踢下线？',
                      ),
                      el(
                        'button',
                        {
                          type: 'button',
                          className: 'dash-btn dash-btn-sm',
                          disabled: Boolean(local.busyAction),
                          onClick: () => {
                            local.confirmAction = '';
                            draw();
                          },
                        },
                        '取消',
                      ),
                    );
                  }
                  return el(
                    'button',
                    {
                      type: 'button',
                      className: 'dash-btn dash-btn-sm',
                      disabled: Boolean(local.busyAction),
                      onClick: () => {
                        local.confirmAction = kickKey;
                        draw();
                      },
                    },
                    isKicking ? '踢出中...' : '踢下线',
                  );
                })(),
                !isSelf
                  ? (() => {
                      const toggleBusyKey = `toggle_status:${selected.user_id}`;
                      const disableConfirmKey = `disable_user:${selected.user_id}`;
                      const isToggling = local.busyAction === toggleBusyKey;
                      if (selected.status === 'active') {
                        if (local.confirmAction === disableConfirmKey) {
                          return el(
                            'div',
                            { style: 'display:inline-flex;gap:6px;align-items:center' },
                            el(
                              'button',
                              {
                                type: 'button',
                                className: 'dash-btn dash-btn-sm dash-btn-danger',
                                disabled: Boolean(local.busyAction),
                                onClick: () => void handleToggleUserStatus(selected),
                              },
                              isToggling ? '禁用中...' : '确认禁用？',
                            ),
                            el(
                              'button',
                              {
                                type: 'button',
                                className: 'dash-btn dash-btn-sm',
                                disabled: Boolean(local.busyAction),
                                onClick: () => {
                                  local.confirmAction = '';
                                  draw();
                                },
                              },
                              '取消',
                            ),
                          );
                        }
                        return el(
                          'button',
                          {
                            type: 'button',
                            className: 'dash-btn dash-btn-sm dash-btn-danger',
                            disabled: Boolean(local.busyAction),
                            onClick: () => {
                              local.confirmAction = disableConfirmKey;
                              draw();
                            },
                          },
                          isToggling ? '禁用中...' : '禁用账号',
                        );
                      }
                      return el(
                        'button',
                        {
                          type: 'button',
                          className: 'dash-btn dash-btn-sm dash-btn-primary',
                          disabled: Boolean(local.busyAction),
                          onClick: () => void handleToggleUserStatus(selected),
                        },
                        isToggling ? '启用中...' : '启用账号',
                      );
                    })()
                  : null,
              ),
            ),
            el(
              'div',
              { className: 'admin-switches-header' },
              el('h3', { style: { margin: '0', fontSize: '14px', fontWeight: '700' } }, '4 大端到端流程功能开关（独立配置 · 保存即生效）'),
              selected.role === 'admin'
                ? el('span', { className: 'admin-pill accent' }, '管理员默认拥有全部 4 项流程权限')
                : el(
                    'div',
                    { className: 'admin-switches-btns' },
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-sm',
                        onClick: () => {
                          for (const spec of local.catalog) {
                            local.featureDraft[spec.key] = 'inherit';
                          }
                          draw();
                        },
                      },
                      '全部恢复默认',
                    ),
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-sm dash-btn-primary',
                        disabled: local.savingFeatures,
                        onClick: saveSelectedUserFeatures,
                      },
                      local.savingFeatures ? '保存中...' : '保存该用户开关',
                    ),
                  ),
            ),
            el(
              'div',
              { className: 'admin-feature-grid' },
              ...local.catalog.map((spec) => {
                const mode = local.featureDraft[spec.key] || 'inherit';
                const sysDefault = Boolean(local.systemDefaults[spec.key] ?? spec.default_enabled);
                const effective =
                  selected.role === 'admin'
                    ? true
                    : mode === 'on'
                      ? true
                      : mode === 'off'
                        ? false
                        : sysDefault;
                return el(
                  'div',
                  { className: `admin-feature-card ${effective ? 'is-on' : 'is-off'}` },
                  el(
                    'div',
                    { className: 'admin-feature-card-top' },
                    el(
                      'div',
                      null,
                      el('strong', null, `${spec.label}开关`),
                      el('span', { className: 'dash-muted dash-mono' }, ` (${spec.key})`),
                    ),
                    el(
                      'span',
                      { className: `admin-pill ${effective ? 'ok' : 'muted'}` },
                      effective ? '当前已开启' : '当前已关闭',
                    ),
                  ),
                  el('p', { className: 'admin-feature-desc' }, spec.description),
                  el(
                    'div',
                    { className: 'admin-entry-tags' },
                    ...(spec.ui_entries || []).map((entry) => el('span', { className: 'admin-entry-tag' }, entry)),
                  ),
                  el(
                    'div',
                    { className: 'admin-feature-foot' },
                    el(
                      'span',
                      { className: 'dash-muted' },
                      `系统默认：${sysDefault ? '开启' : '关闭'}`,
                    ),
                    renderThreeStateSelector(
                      mode,
                      (next) => {
                        local.featureDraft[spec.key] = next;
                        draw();
                      },
                      { disabled: selected.role === 'admin' },
                    ),
                  ),
                );
              }),
            ),
          )
        : el('div', { className: 'admin-card dash-muted' }, '请选择左侧用户查看或配置功能开关'),
    );
  }

  function renderInvitesTab() {
    return el(
      'div',
      { className: 'admin-stack' },
      el(
        'form',
        { className: 'admin-card admin-invite-form', onSubmit: handleCreateInvite },
        el('h2', { className: 'dash-card-heading', style: { marginBottom: '10px' } }, '生成新邀请码（受邀用户注册时自动分配独立租户空间）'),
        el(
          'div',
          { className: 'admin-form-grid' },
          el(
            'label',
            { className: 'auth-field' },
            el('span', { className: 'auth-label' }, '备注（如客户/同事名称）'),
            el('input', {
              type: 'text',
              className: 'dash-input',
              placeholder: '例如：试用客户 A / 运营小王',
              value: local.inviteDraft.note,
              onInput: (e) => {
                local.inviteDraft.note = e.target.value;
              },
            }),
          ),
          el(
            'label',
            { className: 'auth-field' },
            el('span', { className: 'auth-label' }, '可用次数'),
            el('input', {
              type: 'number',
              min: 1,
              max: 1000,
              className: 'dash-input',
              value: local.inviteDraft.max_uses,
              onInput: (e) => {
                local.inviteDraft.max_uses = e.target.value;
              },
            }),
          ),
          el(
            'label',
            { className: 'auth-field' },
            el('span', { className: 'auth-label' }, '有效天数（0 表示不过期）'),
            el('input', {
              type: 'number',
              min: 0,
              max: 365,
              className: 'dash-input',
              value: local.inviteDraft.expires_days,
              onInput: (e) => {
                local.inviteDraft.expires_days = e.target.value;
              },
            }),
          ),
        ),
        el('div', { className: 'auth-label', style: 'margin-top:8px' }, '该邀请码注册后的 4 大流程功能预设：'),
        el(
          'div',
          { className: 'admin-preset-grid' },
          ...local.catalog.map((spec) =>
            el(
              'div',
              { className: 'admin-preset-row' },
              el('span', null, spec.label),
              renderThreeStateSelector(local.inviteDraft.presets[spec.key] || 'inherit', (mode) => {
                local.inviteDraft.presets[spec.key] = mode;
                draw();
              }),
            ),
          ),
        ),
        el(
          'div',
          { style: 'margin-top:12px' },
          el(
            'button',
            {
              type: 'submit',
              className: 'dash-btn dash-btn-primary',
              disabled: Boolean(local.busyAction),
            },
            local.busyAction === 'create_invite' ? '生成中...' : '生成邀请码',
          ),
        ),
      ),
      el(
        'div',
        { className: 'admin-card' },
        el('h2', { className: 'dash-card-heading', style: { marginBottom: '10px' } }, `邀请码记录（${local.invites.length}）`),
        local.invites.length === 0
          ? el('div', { className: 'dash-muted' }, '暂无邀请码，请先在上方生成。')
          : el(
              'div',
              { className: 'admin-table-wrap' },
              ...local.invites.map((inv) =>
                el(
                  'div',
                  { className: 'admin-invite-row' },
                  el(
                    'div',
                    null,
                    el('code', { className: 'admin-invite-code' }, inv.code),
                    inv.note ? el('span', { className: 'dash-muted' }, ` · ${inv.note}`) : null,
                    el(
                      'div',
                      { className: 'dash-muted', style: 'font-size:12px;margin-top:4px' },
                      `已用 ${inv.used_count}/${inv.max_uses} · 过期：${inv.expires_at || '长期有效'} · 预设：${
                        Object.keys(inv.preset_features || {}).length
                          ? Object.entries(inv.preset_features)
                              .map(([k, v]) => `${k}=${v ? '开' : '关'}`)
                              .join(', ')
                          : '跟随系统默认'
                      }`,
                    ),
                  ),
                  el(
                    'div',
                    { className: 'admin-detail-actions' },
                    el(
                      'span',
                      { className: `admin-pill ${inv.is_active ? 'ok' : 'err'}` },
                      inv.is_revoked
                        ? '已作废'
                        : inv.is_expired
                          ? '已过期'
                          : inv.is_exhausted
                            ? '已用尽'
                            : '有效',
                    ),
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'dash-btn dash-btn-sm',
                        onClick: async () => {
                          await navigator.clipboard?.writeText?.(inv.code).catch(() => {});
                          notify('ok', `已复制邀请码：${inv.code}`);
                        },
                      },
                      '复制',
                    ),
                    inv.is_active
                      ? (() => {
                          const revokeKey = `revoke_invite:${inv.invite_id}`;
                          const isRevoking = local.busyAction === revokeKey;
                          if (local.confirmAction === revokeKey) {
                            return el(
                              'div',
                              { style: 'display:inline-flex;gap:6px;align-items:center' },
                              el(
                                'button',
                                {
                                  type: 'button',
                                  className: 'dash-btn dash-btn-sm dash-btn-danger',
                                  disabled: Boolean(local.busyAction),
                                  onClick: () => void handleRevokeInvite(inv),
                                },
                                isRevoking ? '作废中...' : '确认作废？',
                              ),
                              el(
                                'button',
                                {
                                  type: 'button',
                                  className: 'dash-btn dash-btn-sm',
                                  disabled: Boolean(local.busyAction),
                                  onClick: () => {
                                    local.confirmAction = '';
                                    draw();
                                  },
                                },
                                '取消',
                              ),
                            );
                          }
                          return el(
                            'button',
                            {
                              type: 'button',
                              className: 'dash-btn dash-btn-sm dash-btn-danger',
                              disabled: Boolean(local.busyAction),
                              onClick: () => {
                                local.confirmAction = revokeKey;
                                draw();
                              },
                            },
                            isRevoking ? '作废中...' : '作废',
                          );
                        })()
                      : null,
                  ),
                ),
              ),
            ),
      ),
    );
  }

  function renderDefaultsTab() {
    return el(
      'div',
      { className: 'admin-card' },
      el('h2', { className: 'dash-card-heading', style: { marginBottom: '10px' } }, '新用户默认 4 大流程功能模板'),
      el(
        'p',
        { className: 'dash-muted' },
        '未单独覆写的普通用户均跟随此处配置；修改后立即对所有处于「跟随默认」状态的普通用户生效。',
      ),
      el(
        'div',
        { className: 'admin-feature-grid' },
        ...local.catalog.map((spec) => {
          const checked = Boolean(local.defaultsDraft[spec.key] ?? spec.default_enabled);
          return el(
            'label',
            { className: `admin-feature-card admin-default-toggle ${checked ? 'is-on' : 'is-off'}` },
            el(
              'div',
              { className: 'admin-feature-card-top' },
              el('strong', null, `${spec.label}开关`),
              el('input', {
                type: 'checkbox',
                checked,
                onChange: (e) => {
                  local.defaultsDraft[spec.key] = Boolean(e.target.checked);
                  draw();
                },
              }),
            ),
            el('p', { className: 'admin-feature-desc' }, spec.description),
            el(
              'div',
              { className: 'admin-entry-tags' },
              ...(spec.ui_entries || []).map((entry) => el('span', { className: 'admin-entry-tag' }, entry)),
            ),
          );
        }),
      ),
      el(
        'div',
        { style: 'margin-top:14px' },
        el(
          'button',
          {
            type: 'button',
            className: 'dash-btn dash-btn-primary',
            disabled: Boolean(local.busyAction),
            onClick: () => void handleSaveSystemDefaults(),
          },
          local.busyAction === 'save_defaults' ? '保存中...' : '保存系统默认模板',
        ),
      ),
    );
  }

  function renderAuditTab() {
    return el(
      'div',
      { className: 'admin-card' },
      el('h2', { className: 'dash-card-heading', style: { marginBottom: '10px' } }, `近期权限与账号操作审计（${local.auditLogs.length}）`),
      local.auditLogs.length === 0
        ? el('div', { className: 'dash-muted' }, '暂无审计日志')
        : el(
            'div',
            { className: 'admin-audit-list' },
            ...local.auditLogs.map((log) =>
              el(
                'div',
                { className: 'admin-audit-row' },
                el('span', { className: 'dash-mono dash-muted' }, log.created_at),
                el('strong', null, log.actor_username || log.actor_user_id),
                el('span', { className: 'admin-pill' }, log.action),
                el('span', { className: 'dash-muted dash-mono' }, `${log.target_type}:${log.target_id}`),
                el('code', { className: 'admin-audit-detail' }, JSON.stringify(log.detail || {})),
              ),
            ),
          ),
    );
  }

  let adminModalEscapeBound = false;
  function handleAdminModalEscape(e) {
    if (!e || e.key !== 'Escape' || e.__adminModalEscHandled) return;
    if (local.resetPwdUser) {
      if (local.busyAction === 'reset_password') return;
      e.__adminModalEscHandled = true;
      e.preventDefault?.();
      local.resetPwdUser = null;
      local.resetPwdDraft = '';
      local.resetPwdVisible = false;
      local.resetModalError = '';
      draw();
    } else if (local.createModalOpen) {
      if (local.busyAction === 'create_user') return;
      e.__adminModalEscHandled = true;
      e.preventDefault?.();
      local.createModalOpen = false;
      local.createModalError = '';
      local.createPwdVisible = false;
      draw();
    }
  }

  function syncAdminModalEscapeListener() {
    const need = Boolean(local.createModalOpen || local.resetPwdUser);
    if (need && !adminModalEscapeBound) {
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('keydown', handleAdminModalEscape);
        adminModalEscapeBound = true;
      }
    } else if (!need && adminModalEscapeBound) {
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('keydown', handleAdminModalEscape);
        adminModalEscapeBound = false;
      }
    }
  }

  function renderCreateModal() {
    if (!local.createModalOpen) return null;
    const d = local.createDraft;
    const submitting = local.busyAction === 'create_user';
    return el(
      'div',
      {
        className: 'dash-modal-backdrop',
        onKeydown: handleAdminModalEscape,
        onClick: (e) => {
          if (e.target === e.currentTarget && !submitting) {
            local.createModalOpen = false;
            local.createModalError = '';
            local.createPwdVisible = false;
            draw();
          }
        },
      },
      el(
        'form',
        {
          className: 'dash-modal-card admin-create-modal',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '新建用户',
          tabindex: '-1',
          onSubmit: handleCreateUser,
        },
        el('h2', { className: 'dash-card-heading' }, '新建用户（自动分配独立租户空间）'),
        local.createModalError
          ? el('div', { className: 'dash-notice err', role: 'alert' }, local.createModalError)
          : null,
        el(
          'label',
          { className: 'auth-field' },
          el('span', { className: 'auth-label' }, '账号 / 邮箱 *'),
          el('input', {
            type: 'text',
            name: 'admin_create_username',
            autocomplete: 'off',
            className: 'dash-input',
            placeholder: '3-64 位用户名或邮箱',
            value: d.username,
            onInput: (e) => {
              d.username = e.target.value;
            },
          }),
        ),
        el(
          'label',
          { className: 'auth-field' },
          el('span', { className: 'auth-label' }, '显示名称'),
          el('input', {
            type: 'text',
            name: 'admin_create_display_name',
            autocomplete: 'off',
            className: 'dash-input',
            placeholder: '可选',
            value: d.display_name,
            onInput: (e) => {
              d.display_name = e.target.value;
            },
          }),
        ),
        el(
          'label',
          { className: 'auth-field' },
          el('span', { className: 'auth-label' }, '初始密码（至少 8 位） *'),
          (() => {
            const pwdInput = el('input', {
              type: local.createPwdVisible ? 'text' : 'password',
              name: 'admin_create_password',
              autocomplete: 'new-password',
              className: 'dash-input',
              value: d.password,
              onInput: (e) => {
                d.password = e.target.value;
              },
            });
            const toggleBtn = el(
              'button',
              {
                type: 'button',
                className: 'sp-pwd-toggle',
                'aria-pressed': local.createPwdVisible ? 'true' : 'false',
                'aria-label': local.createPwdVisible ? '隐藏初始密码' : '显示初始密码',
                onClick: (e) => {
                  e.preventDefault?.();
                  e.stopPropagation?.();
                  local.createPwdVisible = !local.createPwdVisible;
                  pwdInput.type = local.createPwdVisible ? 'text' : 'password';
                  pwdInput.setAttribute('type', local.createPwdVisible ? 'text' : 'password');
                  toggleBtn.textContent = local.createPwdVisible ? '隐藏' : '显示';
                  toggleBtn.setAttribute('aria-pressed', local.createPwdVisible ? 'true' : 'false');
                  toggleBtn.setAttribute('aria-label', local.createPwdVisible ? '隐藏初始密码' : '显示初始密码');
                },
              },
              local.createPwdVisible ? '隐藏' : '显示',
            );
            return el('div', { className: 'sp-pwd-wrap' }, pwdInput, toggleBtn);
          })(),
        ),
        el(
          'div',
          { className: 'admin-form-grid' },
          el(
            'label',
            { className: 'auth-field' },
            el('span', { className: 'auth-label' }, '角色'),
            el(
              'select',
              {
                className: 'dash-input',
                value: d.role,
                onChange: (e) => {
                  d.role = e.target.value;
                  draw();
                },
              },
              el('option', { value: 'user' }, '普通用户（受 4 开关控制）'),
              el('option', { value: 'admin' }, '管理员（全权限）'),
            ),
          ),
          el(
            'label',
            { className: 'auth-field', style: 'justify-content:flex-end' },
            el(
              'span',
              { style: 'display:flex;align-items:center;gap:6px;padding:8px 0' },
              el('input', {
                type: 'checkbox',
                checked: d.must_change_password,
                onChange: (e) => {
                  d.must_change_password = Boolean(e.target.checked);
                },
              }),
              '要求首次登录修改密码',
            ),
          ),
        ),
        d.role === 'user'
          ? el(
              'div',
              { className: 'admin-preset-grid', style: 'margin-top:8px' },
              ...local.catalog.map((spec) =>
                el(
                  'div',
                  { className: 'admin-preset-row' },
                  el('span', null, spec.label),
                  renderThreeStateSelector(d.overrides[spec.key] || 'inherit', (mode) => {
                    d.overrides[spec.key] = mode;
                    draw();
                  }),
                ),
              ),
            )
          : null,
        el(
          'div',
          { className: 'dash-modal-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn',
              disabled: submitting,
              onClick: () => {
                local.createModalOpen = false;
                local.createModalError = '';
                local.createPwdVisible = false;
                draw();
              },
            },
            '取消',
          ),
          el(
            'button',
            {
              type: 'submit',
              className: 'dash-btn dash-btn-primary',
              disabled: submitting,
            },
            submitting ? '创建中...' : '确认创建',
          ),
        ),
      ),
    );
  }

  function renderResetPasswordModal() {
    if (!local.resetPwdUser) return null;
    const submitting = local.busyAction === 'reset_password';
    return el(
      'div',
      {
        className: 'dash-modal-backdrop',
        onKeydown: handleAdminModalEscape,
        onClick: (e) => {
          if (e.target === e.currentTarget && !submitting) {
            local.resetPwdUser = null;
            local.resetPwdDraft = '';
            local.resetPwdVisible = false;
            local.resetModalError = '';
            draw();
          }
        },
      },
      el(
        'form',
        {
          className: 'dash-modal-card',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': `重置密码：${local.resetPwdUser.username}`,
          tabindex: '-1',
          onSubmit: handleResetPasswordSubmit,
        },
        el('h2', { className: 'dash-card-heading' }, `重置密码：${local.resetPwdUser.username}`),
        el('p', { className: 'dash-muted' }, '重置后将立即踢出该用户的所有在线设备，并要求下次登录修改密码。'),
        local.resetModalError
          ? el('div', { className: 'dash-notice err', role: 'alert' }, local.resetModalError)
          : null,
        el(
          'label',
          { className: 'auth-field' },
          el('span', { className: 'auth-label' }, '新的临时密码（至少 8 位） *'),
          (() => {
            const pwdInput = el('input', {
              type: local.resetPwdVisible ? 'text' : 'password',
              name: 'admin_reset_password',
              autocomplete: 'new-password',
              className: 'dash-input',
              placeholder: '输入新的临时密码（至少 8 位）',
              value: local.resetPwdDraft,
              onInput: (e) => {
                local.resetPwdDraft = e.target.value;
              },
            });
            const toggleBtn = el(
              'button',
              {
                type: 'button',
                className: 'sp-pwd-toggle',
                'aria-pressed': local.resetPwdVisible ? 'true' : 'false',
                'aria-label': local.resetPwdVisible ? '隐藏临时密码' : '显示临时密码',
                onClick: (e) => {
                  e.preventDefault?.();
                  e.stopPropagation?.();
                  local.resetPwdVisible = !local.resetPwdVisible;
                  pwdInput.type = local.resetPwdVisible ? 'text' : 'password';
                  pwdInput.setAttribute('type', local.resetPwdVisible ? 'text' : 'password');
                  toggleBtn.textContent = local.resetPwdVisible ? '隐藏' : '显示';
                  toggleBtn.setAttribute('aria-pressed', local.resetPwdVisible ? 'true' : 'false');
                  toggleBtn.setAttribute('aria-label', local.resetPwdVisible ? '隐藏临时密码' : '显示临时密码');
                },
              },
              local.resetPwdVisible ? '隐藏' : '显示',
            );
            return el('div', { className: 'sp-pwd-wrap' }, pwdInput, toggleBtn);
          })(),
        ),
        el(
          'div',
          { className: 'dash-modal-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn',
              disabled: submitting,
              onClick: () => {
                local.resetPwdUser = null;
                local.resetPwdDraft = '';
                local.resetPwdVisible = false;
                local.resetModalError = '';
                draw();
              },
            },
            '取消',
          ),
          el(
            'button',
            {
              type: 'submit',
              className: 'dash-btn dash-btn-primary',
              disabled: submitting,
            },
            submitting ? '重置中...' : '确认重置',
          ),
        ),
      ),
    );
  }

  function draw() {
    withScrollPreservation(host, () => {
      clearNode(host);
    host.appendChild(
      el(
        'div',
        { className: 'dash-page-header' },
        el(
          'div',
          null,
          el('h1', { className: 'dash-page-title' }, '🛡️ 用户与权限管理'),
          el(
            'p',
            { className: 'dash-muted' },
            '管理多租户用户、签发注册邀请码，并为每位用户单独配置「数据抓取 / 平台发布 / AI 聊天 / 数据分析」4 大流程开关',
          ),
        ),
        el('button', { type: 'button', className: 'dash-btn', onClick: loadAll }, '🔄 刷新'),
      ),
    );

    const tabs = [
      { key: 'users', label: `用户与 4 开关配置 (${local.users.length})` },
      { key: 'invites', label: `邀请码管理 (${local.invites.filter((i) => i.is_active).length})` },
      { key: 'defaults', label: '系统默认模板' },
      { key: 'audit', label: '操作审计日志' },
    ];
    host.appendChild(
      el(
        'div',
        { className: 'dash-seg-tabs', role: 'tablist', 'aria-label': '用户与权限管理分组' },
        ...tabs.map((t) => {
          const active = local.tab === t.key;
          return el(
            'button',
            {
              type: 'button',
              role: 'tab',
              'aria-selected': active ? 'true' : 'false',
              className: `dash-seg-tab${active ? ' is-active' : ''}`,
              onClick: () => {
                local.tab = t.key;
                local.confirmAction = '';
                draw();
              },
            },
            t.label,
          );
        }),
      ),
    );

    if (local.notice) {
      host.appendChild(
        el(
          'div',
          {
            className: `dash-notice ${local.notice.tone}`,
            style: 'display:flex;align-items:center;justify-content:space-between;gap:8px',
          },
          el('span', null, local.notice.text),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              onClick: () => {
                local.notice = null;
                draw();
              },
            },
            '关闭',
          ),
        ),
      );
    }
    if (local.error) {
      host.appendChild(el('div', { className: 'dash-notice err', role: 'alert' }, local.error));
    }
    if (local.loading) {
      host.appendChild(el('div', { className: 'admin-card dash-muted' }, '正在加载用户与权限数据...'));
    } else if (local.tab === 'users') {
      host.appendChild(renderUsersTab());
    } else if (local.tab === 'invites') {
      host.appendChild(renderInvitesTab());
    } else if (local.tab === 'defaults') {
      host.appendChild(renderDefaultsTab());
    } else {
      host.appendChild(renderAuditTab());
    }

    const createModal = renderCreateModal();
    if (createModal) host.appendChild(createModal);
    const resetModal = renderResetPasswordModal();
    if (resetModal) host.appendChild(resetModal);
    syncAdminModalEscapeListener();
    });
  }

  void loadAll();
  return host;
}
