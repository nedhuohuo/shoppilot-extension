/**
 * ShopPilot 商翼工作台登录 / 邀请码注册门禁与首次强制改密弹窗（纯原生 DOM，零 innerHTML）。
 *
 * 后端 API 地址已在构建阶段固定绑定，门禁界面不再提供手动修改服务地址入口。
 */

import { clearNode, el } from '../../shared/dom_primitives.js';
import { APP_NAME } from '../../shared/protocol.js';

function createPasswordField({
  value,
  placeholder,
  autocomplete,
  visible,
  onInput,
  onToggleVisible,
  toggleLabel = '密码',
}) {
  const inputEl = el('input', {
    type: visible ? 'text' : 'password',
    className: 'dash-input',
    placeholder,
    autocomplete,
    value,
    onInput,
  });
  const toggleBtn = el(
    'button',
    {
      type: 'button',
      className: 'sp-pwd-toggle',
      'aria-pressed': visible ? 'true' : 'false',
      'aria-label': visible ? `隐藏${toggleLabel}` : `显示${toggleLabel}`,
      onClick: (e) => {
        e.preventDefault?.();
        e.stopPropagation?.();
        const next = !onToggleVisible();
        inputEl.type = next ? 'text' : 'password';
        inputEl.setAttribute('type', next ? 'text' : 'password');
        toggleBtn.textContent = next ? '隐藏' : '显示';
        toggleBtn.setAttribute('aria-pressed', next ? 'true' : 'false');
        toggleBtn.setAttribute('aria-label', next ? `隐藏${toggleLabel}` : `显示${toggleLabel}`);
      },
    },
    visible ? '隐藏' : '显示',
  );
  return el('div', { className: 'sp-pwd-wrap' }, inputEl, toggleBtn);
}

export function renderAuthGateView({
  health = null,
  healthError = '',
  onRefreshHealth,
  onLogin,
  onRegister,
}) {
  const host = el('div', { className: 'auth-gate-wrap' });
  const local = {
    mode: 'login', // 'login' | 'register'
    checkingHealth: false,
    serverStatus: health
      ? { ok: true, text: '核心服务在线，可直接登录' }
      : healthError
        ? { ok: false, text: healthError }
        : { ok: false, text: '暂未连接到后端服务，请稍后重试' },
    username: '',
    displayName: '',
    inviteCode: '',
    password: '',
    confirmPassword: '',
    showPassword: false,
    showConfirmPassword: false,
    totpRequired: false,
    totpCode: '',
    busy: false,
    error: '',
  };

  async function handleCheckHealth() {
    if (!onRefreshHealth || local.checkingHealth) return;
    local.checkingHealth = true;
    draw();
    try {
      const h = await onRefreshHealth();
      local.serverStatus = h?.ok
        ? { ok: true, text: '核心服务在线，可直接登录' }
        : { ok: false, text: '核心服务响应异常' };
    } catch (err) {
      local.serverStatus = { ok: false, text: err?.message || '无法连接后端服务' };
    } finally {
      local.checkingHealth = false;
      draw();
    }
  }

  async function handleSubmit(evt) {
    evt.preventDefault();
    if (local.busy) return;
    local.error = '';

    const username = local.username.trim();
    const password = local.password;
    if (!username || !password) {
      local.error = '请输入账号和密码';
      draw();
      return;
    }
    if (local.mode === 'register') {
      const invite = local.inviteCode.trim();
      if (!invite) {
        local.error = '当前仅支持邀请码注册，请填写管理员提供的邀请码';
        draw();
        return;
      }
      if (password.length < 8) {
        local.error = '密码长度至少 8 位';
        draw();
        return;
      }
      if (password !== local.confirmPassword) {
        local.error = '两次输入的密码不一致';
        draw();
        return;
      }
    }

    local.busy = true;
    draw();
    try {
      if (local.mode === 'register') {
        await onRegister({
          username,
          display_name: local.displayName.trim(),
          invite_code: local.inviteCode.trim(),
          password,
        });
      } else {
        await onLogin({
          username,
          password,
          totp_code: local.totpCode.trim(),
        });
      }
    } catch (err) {
      if (err?.code === 'totp_required' || err?.payload?.totp_required) {
        local.totpRequired = true;
      }
      local.error = err?.message || (local.mode === 'register' ? '邀请码注册失败' : '登录失败');
      local.busy = false;
      draw();
    }
  }

  function draw() {
    clearNode(host);
    const isReg = local.mode === 'register';

    const formFields = [];
    if (isReg) {
      formFields.push(
        el(
          'label',
          { className: 'auth-field' },
          el('span', { className: 'auth-label' }, '邀请码 *'),
          el('input', {
            type: 'text',
            className: 'dash-input',
            placeholder: '管理员签发的邀请码（如 INV-XXXX-XXXX-XXXX）',
            value: local.inviteCode,
            onInput: (e) => {
              local.inviteCode = e.target.value;
            },
          }),
        ),
      );
    }

    formFields.push(
      el(
        'label',
        { className: 'auth-field' },
        el('span', { className: 'auth-label' }, '账号 / 邮箱 *'),
        el('input', {
          type: 'text',
          className: 'dash-input',
          placeholder: isReg ? '3-64 位用户名或邮箱（如 ops@example.com）' : '输入用户名或邮箱账号',
          autocomplete: 'username',
          value: local.username,
          onInput: (e) => {
            local.username = e.target.value;
          },
        }),
      ),
    );

    if (isReg) {
      formFields.push(
        el(
          'label',
          { className: 'auth-field' },
          el('span', { className: 'auth-label' }, '显示名称（可选）'),
          el('input', {
            type: 'text',
            className: 'dash-input',
            placeholder: '例如：张三（运营）',
            value: local.displayName,
            onInput: (e) => {
              local.displayName = e.target.value;
            },
          }),
        ),
      );
    }

    formFields.push(
      el(
        'label',
        { className: 'auth-field' },
        el('span', { className: 'auth-label' }, isReg ? '设置密码（至少 8 位） *' : '密码 *'),
        createPasswordField({
          value: local.password,
          placeholder: isReg ? '至少 8 位密码' : '输入登录密码',
          autocomplete: isReg ? 'new-password' : 'current-password',
          visible: local.showPassword,
          toggleLabel: '密码',
          onInput: (e) => {
            local.password = e.target.value;
          },
          onToggleVisible: () => {
            const prev = local.showPassword;
            local.showPassword = !prev;
            return prev;
          },
        }),
      ),
    );

    if (!isReg && local.totpRequired) {
      formFields.push(
        el(
          'label',
          { className: 'auth-field' },
          el('span', { className: 'auth-label' }, '两步验证码（Authenticator 6 位动态码或恢复码） *'),
          el('input', {
            type: 'text',
            inputmode: 'numeric',
            className: 'dash-input',
            placeholder: '输入 6 位动态码（如 123456）或 8 位恢复码',
            autocomplete: 'one-time-code',
            value: local.totpCode,
            onInput: (e) => {
              local.totpCode = e.target.value;
            },
          }),
        ),
      );
    }

    if (isReg) {
      formFields.push(
        el(
          'label',
          { className: 'auth-field' },
          el('span', { className: 'auth-label' }, '确认密码 *'),
          createPasswordField({
            value: local.confirmPassword,
            placeholder: '再次输入密码',
            autocomplete: 'new-password',
            visible: local.showConfirmPassword,
            toggleLabel: '确认密码',
            onInput: (e) => {
              local.confirmPassword = e.target.value;
            },
            onToggleVisible: () => {
              const prev = local.showConfirmPassword;
              local.showConfirmPassword = !prev;
              return prev;
            },
          }),
        ),
      );
    }

    const card = el(
      'div',
      { className: 'auth-gate-card' },
      el('h1', { className: 'auth-gate-title', style: { margin: '0' } }, APP_NAME),
      el(
        'div',
        { className: 'auth-gate-sub' },
        '多租户独立数据空间 · 登录后自动进入已授权工作台',
      ),
      el(
        'div',
        { className: 'auth-mode-tabs' },
        el(
          'button',
          {
            type: 'button',
            className: `auth-mode-tab ${!isReg ? 'is-active' : ''}`,
            onClick: () => {
              local.mode = 'login';
              local.error = '';
              draw();
            },
          },
          '账号登录',
        ),
        el(
          'button',
          {
            type: 'button',
            className: `auth-mode-tab ${isReg ? 'is-active' : ''}`,
            onClick: () => {
              local.mode = 'register';
              local.error = '';
              draw();
            },
          },
          '邀请码注册',
        ),
      ),
      local.error ? el('div', { className: 'auth-alert err', role: 'alert' }, local.error) : null,
      el(
        'form',
        { className: 'auth-form', onSubmit: handleSubmit },
        ...formFields,
        el(
          'button',
          {
            type: 'submit',
            className: 'dash-btn dash-btn-primary auth-submit',
            disabled: local.busy,
          },
          local.busy
            ? isReg
              ? '正在创建独立工作区并登录...'
              : '正在登录...'
            : isReg
              ? '验证邀请码并注册登录'
              : '登录工作台',
        ),
      ),
      el(
        'div',
        { className: 'auth-server-box' },
        el(
          'div',
          { className: 'auth-server-head' },
          el(
            'span',
            { className: `auth-server-status ${local.serverStatus?.ok ? 'ok' : 'err'}` },
            local.serverStatus?.text || '',
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              disabled: local.checkingHealth,
              onClick: handleCheckHealth,
            },
            local.checkingHealth ? '检测中...' : '刷新状态',
          ),
        ),
      ),
    );
    host.appendChild(card);
  }

  draw();
  return host;
}

export function renderMustChangePasswordModal({ user, onChangePassword, onLogout }) {
  const host = el('div', { className: 'dash-modal-backdrop' });
  const local = {
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
    showCurrentPassword: false,
    showNewPassword: false,
    showConfirmPassword: false,
    busy: false,
    error: '',
  };

  async function submit(evt) {
    evt.preventDefault();
    if (local.busy) return;
    local.error = '';
    if (!local.currentPassword || !local.newPassword) {
      local.error = '请填写当前密码与新密码';
      draw();
      return;
    }
    if (local.newPassword.length < 8) {
      local.error = '新密码长度至少 8 位';
      draw();
      return;
    }
    if (local.newPassword !== local.confirmPassword) {
      local.error = '两次输入的新密码不一致';
      draw();
      return;
    }
    local.busy = true;
    draw();
    try {
      await onChangePassword({
        current_password: local.currentPassword,
        new_password: local.newPassword,
      });
    } catch (err) {
      local.error = err?.message || '修改密码失败';
      local.busy = false;
      draw();
    }
  }

  function draw() {
    clearNode(host);
    host.appendChild(
      el(
        'div',
        { className: 'dash-modal-card auth-pwd-modal' },
        el('h2', { style: { margin: '0', fontSize: '16px', fontWeight: '700', color: 'var(--sp-fg)' } }, '🔐 首次登录请修改初始密码'),
        el(
          'p',
          { className: 'dash-muted' },
          `当前账号「${user?.username || ''}」正使用系统生成的初始密码或管理员重置密码，修改密码后将自动解锁全部已授权功能。`,
        ),
        local.error ? el('div', { className: 'auth-alert err', role: 'alert' }, local.error) : null,
        el(
          'form',
          { className: 'auth-form', onSubmit: submit },
          el(
            'label',
            { className: 'auth-field' },
            el('span', { className: 'auth-label' }, '当前密码'),
            createPasswordField({
              value: local.currentPassword,
              autocomplete: 'current-password',
              visible: local.showCurrentPassword,
              toggleLabel: '当前密码',
              onInput: (e) => {
                local.currentPassword = e.target.value;
              },
              onToggleVisible: () => {
                const prev = local.showCurrentPassword;
                local.showCurrentPassword = !prev;
                return prev;
              },
            }),
          ),
          el(
            'label',
            { className: 'auth-field' },
            el('span', { className: 'auth-label' }, '新密码（至少 8 位）'),
            createPasswordField({
              value: local.newPassword,
              autocomplete: 'new-password',
              visible: local.showNewPassword,
              toggleLabel: '新密码',
              onInput: (e) => {
                local.newPassword = e.target.value;
              },
              onToggleVisible: () => {
                const prev = local.showNewPassword;
                local.showNewPassword = !prev;
                return prev;
              },
            }),
          ),
          el(
            'label',
            { className: 'auth-field' },
            el('span', { className: 'auth-label' }, '确认新密码'),
            createPasswordField({
              value: local.confirmPassword,
              autocomplete: 'new-password',
              visible: local.showConfirmPassword,
              toggleLabel: '确认新密码',
              onInput: (e) => {
                local.confirmPassword = e.target.value;
              },
              onToggleVisible: () => {
                const prev = local.showConfirmPassword;
                local.showConfirmPassword = !prev;
                return prev;
              },
            }),
          ),
          el(
            'div',
            { className: 'dash-modal-actions' },
            el(
              'button',
              { type: 'button', className: 'dash-btn', onClick: () => onLogout?.() },
              '退出登录',
            ),
            el(
              'button',
              { type: 'submit', className: 'dash-btn dash-btn-primary', disabled: local.busy },
              local.busy ? '提交中...' : '确认修改密码',
            ),
          ),
        ),
      ),
    );
  }

  draw();
  return host;
}
