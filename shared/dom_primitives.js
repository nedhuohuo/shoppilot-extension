/**
 * 安全 DOM 构建与受控表单稳定写入原语
 * - 严禁使用 innerHTML（防 XSS / 电商页内容注入污染）
 * - 提供 React/Vue 受控输入框的原生 setter + 失焦回读校验
 */

export function el(tag, attrs = null, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'html' || key === 'innerHTML') {
        throw new Error('安全禁止：不得通过 el() 写入 innerHTML');
      }
      if (key === 'className') {
        node.className = String(value);
      } else if (key === 'style' && typeof value === 'object') {
        Object.assign(node.style, value);
      } else if (key === 'dataset' && typeof value === 'object') {
        for (const [dk, dv] of Object.entries(value)) {
          if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
        }
      } else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key in node && typeof value === 'boolean') {
        node[key] = value;
      } else {
        node.setAttribute(key, value === true ? '' : String(value));
      }
    }
  }
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

/**
 * 向已有节点追加子节点，跳过 null/undefined/false。
 * 原生 Element.append(null) 会把 null 转成文本 "null" 渲染到页面上，条件渲染必须走此函数。
 */
export function appendChildren(parent, ...children) {
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return parent;
}

export function clearNode(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/**
 * 在原地重绘 DOM 容器期间锁定高度并恢复窗口及全部可滚动祖先的滚动位置，
 * 彻底避免 clearNode / 重建子节点瞬间高度塌陷导致浏览器自动跳回页面顶部。
 */
export function withScrollPreservation(container, renderFn, { preserveScroll = true } = {}) {
  if (!preserveScroll || !container) {
    return renderFn();
  }
  const hasWindow = typeof window !== 'undefined' && typeof window.scrollTo === 'function';
  const prevScrollX = hasWindow ? Number(window.scrollX ?? window.pageXOffset ?? 0) : 0;
  const prevScrollY = hasWindow ? Number(window.scrollY ?? window.pageYOffset ?? 0) : 0;

  const scrollSnapshots = [];
  const docBody = typeof document !== 'undefined' ? document.body : null;
  const docEl = typeof document !== 'undefined' ? document.documentElement : null;
  let cur = container;
  let guard = 0;
  while (cur && cur !== docBody && cur !== docEl && guard < 32) {
    guard += 1;
    const st = Number(cur.scrollTop || 0);
    const sl = Number(cur.scrollLeft || 0);
    if (st > 0 || sl > 0) {
      scrollSnapshots.push({ el: cur, scrollTop: st, scrollLeft: sl });
    }
    cur = cur.parentNode || cur.parentElement || null;
  }

  const prevMinHeight = container.style ? container.style.minHeight : undefined;
  const prevHeight =
    typeof container.getBoundingClientRect === 'function'
      ? Number(container.getBoundingClientRect()?.height || 0)
      : 0;
  if (prevHeight > 0 && container.style) {
    container.style.minHeight = `${Math.ceil(prevHeight)}px`;
  }

  const restoreAll = () => {
    for (const snap of scrollSnapshots) {
      if (typeof snap.el.scrollTop === 'number') snap.el.scrollTop = snap.scrollTop;
      if (typeof snap.el.scrollLeft === 'number') snap.el.scrollLeft = snap.scrollLeft;
    }
    if (hasWindow) {
      const curY = Number(window.scrollY ?? window.pageYOffset ?? 0);
      const curX = Number(window.scrollX ?? window.pageXOffset ?? 0);
      if (curY !== prevScrollY || curX !== prevScrollX) {
        window.scrollTo(prevScrollX, prevScrollY);
      }
    }
  };

  let result;
  try {
    result = renderFn();
  } finally {
    restoreAll();
    if (prevHeight > 0 && container.style) {
      container.style.minHeight = prevMinHeight || '';
    }
    restoreAll();
  }
  return result;
}

/**
 * 原子替换容器子节点并保持滚动位置（优先使用原生 replaceChildren，降级兼容 MockNode）。
 */
export function replaceChildrenStable(container, ...children) {
  const flatNodes = [];
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    flatNodes.push(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return withScrollPreservation(container, () => {
    if (typeof container.replaceChildren === 'function') {
      container.replaceChildren(...flatNodes);
    } else {
      clearNode(container);
      for (const node of flatNodes) {
        container.append(node);
      }
    }
  });
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

/**
 * 针对 React / Vue / AntD / Fusion 等受控输入组件写入值并做失焦回读校验。
 * 属于 L1 纯本地 DOM 操作，耗时 ~40ms。
 */
export async function setNativeInputValue(inputEl, value, { settleMs = 45 } = {}) {
  if (!inputEl) {
    return { ok: false, reason: 'input_not_found', expected: String(value ?? ''), actual: '' };
  }
  const targetStr = String(value ?? '');
  const proto = inputEl.tagName === 'TEXTAREA'
    ? globalThis.HTMLTextAreaElement?.prototype
    : globalThis.HTMLInputElement?.prototype;
  const nativeSetter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;

  inputEl.focus?.();
  if (typeof inputEl.select === 'function') {
    try { inputEl.select(); } catch { /* ignore */ }
  }
  if (nativeSetter) {
    nativeSetter.call(inputEl, targetStr);
  } else {
    inputEl.value = targetStr;
  }

  const InputEvt = globalThis.InputEvent || globalThis.Event;
  inputEl.dispatchEvent(new InputEvt('input', { bubbles: true }));
  inputEl.dispatchEvent(new Event('change', { bubbles: true }));
  inputEl.blur?.();
  inputEl.dispatchEvent(new Event('blur', { bubbles: true }));

  if (settleMs > 0) await sleep(settleMs);
  const actual = String(inputEl.value ?? '');
  const ok = actual.trim() === targetStr.trim();
  return {
    ok,
    expected: targetStr,
    actual,
    reason: ok ? '' : 'readback_mismatch',
  };
}

/**
 * 将 base64 载荷转为标准 File 对象并通过 DataTransfer 注入 <input type="file">。
 */
export function injectFilesToInput(fileInput, fileSpecs) {
  if (!fileInput || typeof DataTransfer === 'undefined') {
    return { ok: false, reason: 'file_input_or_datatransfer_unavailable' };
  }
  const dt = new DataTransfer();
  for (const spec of fileSpecs) {
    const binary = atob(spec.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const file = new File([bytes], spec.filename || 'asset.jpg', {
      type: spec.contentType || 'application/octet-stream',
    });
    dt.items.add(file);
  }
  fileInput.files = dt.files;
  fileInput.dispatchEvent(new Event('input', { bubbles: true }));
  fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, count: dt.files.length };
}

export async function waitForSelector(selector, { root = document, timeoutMs = 6000, intervalMs = 150 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const found = root.querySelector(selector);
    if (found) return found;
    await sleep(intervalMs);
  }
  return null;
}

/**
 * 判断键盘事件是否处于中文/日文等 IME 组合输入态，避免按 Enter 选词误触发表单提交。
 */
export function isImeComposing(e) {
  return Boolean(e && (e.isComposing || e.keyCode === 229 || e.which === 229));
}
