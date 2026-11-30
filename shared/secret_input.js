/**
 * 加密凭据输入框通用状态管理（零依赖，复用至核心服务设置 / AI 模型中心 / Dify 配置）。
 *
 * 约定：
 * 1. 已加密保存的密钥在未编辑时回显固定加密占位符号（SECRET_MASK_SENTINEL），避免输入框看起来像空白；
 * 2. 点击「测试连通性」时始终严格使用当前表单输入：
 *    - 未改动且已保存 -> 不传明文覆盖，后端自动使用已加密保存的密钥配合当前表单其余字段测试；
 *    - 已输入新内容 -> 传入当前输入的新密钥进行试连（不落盘覆盖）；
 *    - 显式清空输入 -> 按空密钥试连，绝不静默沿用旧密钥造成假阳性。
 * 3. 保存时仅在用户输入了新密钥时提交明文，绝不将占位符号写入后端。
 */

export const SECRET_MASK_SENTINEL = '••••••••••••••••';

export function createSecretDraft(hasSaved = false) {
  return {
    hasSaved: Boolean(hasSaved),
    touched: false,
    value: '',
  };
}

export function syncSecretDraftSaved(draft, hasSaved) {
  if (!draft || typeof draft !== 'object') {
    return createSecretDraft(hasSaved);
  }
  draft.hasSaved = Boolean(hasSaved);
  draft.touched = false;
  draft.value = '';
  return draft;
}

export function getSecretDisplayValue(draft) {
  if (!draft) return '';
  if (!draft.touched && draft.hasSaved) {
    return SECRET_MASK_SENTINEL;
  }
  return String(draft.value || '');
}

export function isSecretDraftDirty(draft) {
  if (!draft) return false;
  return Boolean(draft.touched && String(draft.value || '').trim() !== '');
}

export function isSecretMaskValue(raw) {
  const s = String(raw ?? '').trim();
  return Boolean(s) && (s === SECRET_MASK_SENTINEL || /^•{4,}$/.test(s) || s.includes('••••'));
}

export function handleSecretFocus(draft, inputEl) {
  if (!draft || draft.touched || !draft.hasSaved) return;
  if (typeof inputEl?.select === 'function') {
    try {
      inputEl.select();
    } catch {
      // ignore in non-browser test shims
    }
  }
}

export function handleSecretInput(draft, rawValue, inputEl = null) {
  if (!draft) return false;
  const raw = String(rawValue ?? '');
  if (!draft.touched && draft.hasSaved) {
    if (raw === SECRET_MASK_SENTINEL) {
      return false;
    }
    let cleaned = raw;
    if (raw.includes(SECRET_MASK_SENTINEL)) {
      cleaned = raw.split(SECRET_MASK_SENTINEL).join('');
    } else if (/^•+$/.test(raw)) {
      cleaned = '';
    }
    draft.touched = true;
    draft.value = cleaned;
    if (inputEl && inputEl.value !== cleaned) {
      inputEl.value = cleaned;
    }
    return true;
  }
  draft.touched = true;
  draft.value = raw;
  return true;
}

/**
 * 解析测试连通性时该加密字段应使用的模式：
 * - { mode: 'saved' }：显示为已保存加密符号且未改动，由后端/SW 使用已保存密钥；
 * - { mode: 'input', value }：用户当前输入了新密钥，测试时传入该新密钥；
 * - { mode: 'empty', value: '' }：当前输入为空（未保存或已被用户手动清空）。
 */
export function resolveSecretForTest(draft) {
  if (!draft) return { mode: 'empty', value: '' };
  if (!draft.touched && draft.hasSaved) {
    return { mode: 'saved' };
  }
  const clean = String(draft.value || '').trim();
  if (clean && !isSecretMaskValue(clean)) {
    return { mode: 'input', value: clean };
  }
  return { mode: 'empty', value: '' };
}

/**
 * 解析保存时是否应提交新密钥；未改动或已清空时返回 undefined（保留已保存密钥，删除须走显式清除）。
 */
export function resolveSecretForSave(draft) {
  if (!draft || !draft.touched) return undefined;
  const clean = String(draft.value || '').trim();
  if (!clean || isSecretMaskValue(clean)) return undefined;
  return clean;
}
