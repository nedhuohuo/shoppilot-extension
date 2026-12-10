/**
 * 常用类目树形选择器与手动树数据编辑器（纯 DOM / 零 innerHTML）
 *
 * 特性：
 * 1. 内置常用电商类目树（覆盖骑行装备、运动户外、箱包皮具、五金工具、3C数码配件、汽车/摩旅、家居日用等），
 *    不强求覆盖全量类目；
 * 2. 支持直接输入/搜索过滤/展开收起树节点点选完整路径（如 `一级 > 二级 > 三级`）；
 * 3. 支持手动编辑类目树数据（单条快捷新增 + 整树多行路径编辑 + 恢复默认），持久化保存于 `chrome.storage.local`；
 * 4. 局部 DOM 更新，搜索与输入绝不触发外层整页重绘、绝不丢焦点。
 */

import { appendChildren, clearNode, el } from '../../shared/dom_primitives.js';

export const CATEGORY_TREE_STORAGE_KEY = 'customCategoryTreePathsV1';

export const DEFAULT_CATEGORY_PATHS = Object.freeze([
  // 自行车 / 骑行装备（常用核心品类）
  '自行车/骑行装备/零配件 > 自行车/单车装备 > 自行车包/车架包/三角包',
  '自行车/骑行装备/零配件 > 自行车/单车装备 > 自行车手机架',
  '自行车/骑行装备/零配件 > 自行车/单车装备 > 自行车灯',
  '自行车/骑行装备/零配件 > 自行车/单车装备 > 码表架',
  '自行车/骑行装备/零配件 > 自行车/单车装备 > 水壶架',
  '自行车/骑行装备/零配件 > 自行车/单车装备 > 捆扎带/车把带',
  '自行车/骑行装备/零配件 > 自行车/单车装备 > 打气筒/便携工具',
  '自行车/骑行装备/零配件 > 骑行服饰/骑行装备 > 骑行头盔',
  '自行车/骑行装备/零配件 > 骑行服饰/骑行装备 > 骑行眼镜/风镜',
  '自行车/骑行装备/零配件 > 骑行服饰/骑行装备 > 自行车手套',
  '自行车/骑行装备/零配件 > 骑行服饰/骑行装备 > 骑行服/骑行裤',
  '自行车/骑行装备/零配件 > 骑行服饰/骑行装备 > 骑行背包/腰包',
  '自行车/骑行装备/零配件 > 自行车零/配件 > 脚踏/轴承/滚珠',
  '自行车/骑行装备/零配件 > 自行车零/配件 > 把立/车把/把套',
  '自行车/骑行装备/零配件 > 自行车零/配件 > 坐垫/座管',
  '自行车/骑行装备/零配件 > 自行车零/配件 > 货架/挡泥板',

  // 运动户外
  '运动户外 > 户外装备 > 户外背包/登山包',
  '运动户外 > 户外装备 > 防水袋/干湿分离袋',
  '运动户外 > 户外装备 > 露营灯/头灯',
  '运动户外 > 户外装备 > 户外水具/水壶',
  '运动户外 > 运动护具 > 护膝/护腕/护肘',

  // 汽车 / 摩旅用品
  '汽车/摩旅用品 > 摩托车装备 > 摩托车边包/尾包',
  '汽车/摩旅用品 > 摩托车装备 > 摩托车油箱包',
  '汽车/摩旅用品 > 车载配件 > 车载手机支架',
  '汽车/摩旅用品 > 车载配件 > 车载收纳箱',

  // 箱包皮具
  '箱包皮具 > 功能箱包 > 双肩包/通勤包',
  '箱包皮具 > 功能箱包 > 胸包/斜挎包',
  '箱包皮具 > 功能箱包 > 腰包/腿包',
  '箱包皮具 > 功能箱包 > 收纳包/工具包',

  // 五金工具
  '五金工具 > 测量工具 > 卷尺/卡尺/直尺',
  '五金工具 > 手动工具 > 组合工具套装',
  '五金工具 > 手动工具 > 螺丝刀/扳手',
  '五金工具 > 工具收纳 > 工具箱/工具包',

  // 3C 数码配件
  '3C数码配件 > 手机配件 > 手机支架',
  '3C数码配件 > 手机配件 > 数据线/充电器',
  '3C数码配件 > 摄影配件 > 运动相机配件',
  '3C数码配件 > 数码收纳 > 数码收纳包',

  // 家居日用
  '家居日用 > 收纳整理 > 收纳盒/收纳袋',
  '家居日用 > 收纳整理 > 旅行收纳',
  '家居日用 > 居家百货 > 挂钩/粘钩',
]);

/**
 * 规整单条类目路径（统一分隔符为 ` > `，去除空段与首尾空白）。
 */
export function normalizeCategoryPath(rawPath) {
  const parts = String(rawPath || '')
    .split(/[>＞]/)
    .map((seg) => seg.trim())
    .filter(Boolean);
  return parts.join(' > ');
}

/**
 * 将多条类目路径构建为层级树：[{ name, path, children: [...] }]
 */
export function parsePathsToTree(paths) {
  const list = Array.isArray(paths) ? paths : [];
  const roots = [];

  for (const raw of list) {
    const clean = normalizeCategoryPath(raw);
    if (!clean) continue;
    const segments = clean.split(' > ');
    let level = roots;
    const prefix = [];
    for (const seg of segments) {
      prefix.push(seg);
      const curPath = prefix.join(' > ');
      let node = level.find((item) => item.name === seg);
      if (!node) {
        node = { name: seg, path: curPath, children: [] };
        level.push(node);
      }
      level = node.children;
    }
  }
  return roots;
}

/**
 * 将树结构还原为按行展示的叶子路径列表（保留非空节点路径）。
 */
export function serializeTreeToPaths(tree) {
  const out = [];
  const walk = (nodes) => {
    for (const node of nodes || []) {
      if (!node || !node.name) continue;
      if (Array.isArray(node.children) && node.children.length > 0) {
        walk(node.children);
      } else {
        const clean = normalizeCategoryPath(node.path || node.name);
        if (clean && !out.includes(clean)) out.push(clean);
      }
    }
  };
  walk(tree);
  return out;
}

/**
 * 解析手动编辑区文本（支持每行一条 `一级 > 二级 > 三级` 路径，或 JSON 字符串数组）。
 */
export function parseCategoryTreeText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return [];
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        const flat = [];
        const walkJson = (items, prefix = []) => {
          for (const item of items) {
            if (typeof item === 'string') {
              const p = normalizeCategoryPath(prefix.length ? [...prefix, item].join(' > ') : item);
              if (p && !flat.includes(p)) flat.push(p);
            } else if (item && typeof item === 'object' && item.name) {
              const nextPrefix = [...prefix, String(item.name).trim()].filter(Boolean);
              if (Array.isArray(item.children) && item.children.length > 0) {
                walkJson(item.children, nextPrefix);
              } else {
                const p = normalizeCategoryPath(nextPrefix.join(' > '));
                if (p && !flat.includes(p)) flat.push(p);
              }
            }
          }
        };
        walkJson(parsed);
        return flat;
      }
    } catch {
      // 回退按行解析
    }
  }

  const seen = new Set();
  const result = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
    const normalized = normalizeCategoryPath(trimmed);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

/**
 * 向现有路径列表添加一条新路径（自动规范化与去重）。
 */
export function addPathToList(paths, rawPath) {
  const normalized = normalizeCategoryPath(rawPath);
  const current = Array.isArray(paths) ? [...paths] : [];
  if (!normalized) return { paths: current, added: false, path: '' };
  if (current.includes(normalized)) {
    return { paths: current, added: false, path: normalized };
  }
  return { paths: [...current, normalized], added: true, path: normalized };
}

/**
 * 按关键词递归过滤类目树：命中节点或其任一子节点均保留。
 */
export function filterCategoryTree(tree, keyword) {
  const q = String(keyword || '').trim().toLowerCase();
  if (!q) return tree;
  const matchNodes = (nodes) => {
    const kept = [];
    for (const node of nodes || []) {
      const selfHit =
        node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q);
      const matchedChildren = matchNodes(node.children || []);
      if (selfHit || matchedChildren.length > 0) {
        kept.push({
          ...node,
          children: selfHit && matchedChildren.length === 0 ? node.children || [] : matchedChildren,
        });
      }
    }
    return kept;
  };
  return matchNodes(tree);
}

export async function loadStoredCategoryPaths() {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
      const res = await chrome.storage.local.get(CATEGORY_TREE_STORAGE_KEY);
      const saved = res?.[CATEGORY_TREE_STORAGE_KEY];
      if (Array.isArray(saved) && saved.length > 0) {
        return saved.map(normalizeCategoryPath).filter(Boolean);
      }
    } else if (typeof globalThis.localStorage !== 'undefined') {
      const raw = globalThis.localStorage.getItem(CATEGORY_TREE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map(normalizeCategoryPath).filter(Boolean);
        }
      }
    }
  } catch {
    // 读取失败时回退内置常用类目
  }
  return [...DEFAULT_CATEGORY_PATHS];
}

export async function saveStoredCategoryPaths(paths) {
  const clean = Array.isArray(paths)
    ? [...new Set(paths.map(normalizeCategoryPath).filter(Boolean))]
    : [];
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
      await chrome.storage.local.set({ [CATEGORY_TREE_STORAGE_KEY]: clean });
    } else if (typeof globalThis.localStorage !== 'undefined') {
      globalThis.localStorage.setItem(CATEGORY_TREE_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // 忽略测试环境无存储错误
  }
  return clean;
}

/**
 * 创建可复用「目标类目路径」复合控件：
 * - 顶部：文本输入框 + 「选择类目」按钮 + 「编辑类目树」按钮；
 * - 树形选择面板：关键词过滤 + 多级展开/折叠树 + 点击叶子选中完整路径；
 * - 手动编辑面板：单条快捷新增 + 多行路径文本编辑 + 保存/恢复默认。
 */
export function createCategoryTreeField({
  value = '',
  paths = null,
  onChange,
  onSavePaths,
} = {}) {
  let currentValue = String(value || '');
  let categoryPaths = Array.isArray(paths) && paths.length > 0
    ? paths.map(normalizeCategoryPath).filter(Boolean)
    : [...DEFAULT_CATEGORY_PATHS];

  let panelMode = 'closed'; // 'closed' | 'picker' | 'editor'
  let filterText = '';
  let editorStatus = null;
  const expandedPaths = new Set();

  function expandAncestorsFor(targetPath) {
    const clean = normalizeCategoryPath(targetPath);
    if (!clean) return;
    const segs = clean.split(' > ');
    const acc = [];
    for (let i = 0; i < segs.length - 1; i += 1) {
      acc.push(segs[i]);
      expandedPaths.add(acc.join(' > '));
    }
  }

  expandAncestorsFor(currentValue);

  const root = el('div', { className: 'dash-field cat-field-root' });
  const inputEl = el('input', {
    type: 'text',
    className: 'dash-input cat-path-input',
    placeholder: '可直接输入或点右侧树形选择（如：自行车/骑行装备/零配件 > 自行车/单车装备 > 自行车包/车架包/三角包）',
    value: currentValue,
    onInput: (e) => {
      currentValue = e.target.value;
      onChange?.(currentValue);
      if (panelMode === 'picker') {
        renderTreeList();
      }
    },
  });

  const pickerToggleBtn = el(
    'button',
    {
      type: 'button',
      className: 'dash-btn dash-btn-sm cat-toggle-btn',
      onClick: () => {
        panelMode = panelMode === 'picker' ? 'closed' : 'picker';
        if (panelMode === 'picker') {
          expandAncestorsFor(currentValue);
        }
        renderPanel();
      },
    },
    '选择类目 ▾',
  );

  const editorToggleBtn = el(
    'button',
    {
      type: 'button',
      className: 'dash-btn dash-btn-sm cat-edit-btn',
      title: '手动增删改常用类目树数据',
      onClick: () => {
        panelMode = panelMode === 'editor' ? 'closed' : 'editor';
        editorStatus = null;
        renderPanel();
      },
    },
    '编辑类目树',
  );

  const panelHost = el('div', {
    className: 'cat-panel-host',
    onClick: (e) => e?.stopPropagation?.(),
  });
  let treeListContainer = null;
  let dismissListenersBound = false;

  function closePanel() {
    if (panelMode === 'closed') return;
    panelMode = 'closed';
    renderPanel();
  }

  const handleWindowKeydown = (e) => {
    if (root.isConnected === false) {
      unbindDismissListeners();
      return;
    }
    if (panelMode === 'closed') return;
    if (e?.key === 'Escape') {
      e.preventDefault?.();
      e.stopPropagation?.();
      closePanel();
    }
  };

  const handleOutsideClick = (e) => {
    if (root.isConnected === false) {
      unbindDismissListeners();
      return;
    }
    if (panelMode === 'closed') return;
    const target = e?.target;
    if (target && (target === root || root.contains?.(target))) return;
    if (typeof e?.composedPath === 'function' && e.composedPath().includes(root)) return;
    closePanel();
  };

  function bindDismissListeners() {
    if (dismissListenersBound) return;
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', handleWindowKeydown, true);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('click', handleOutsideClick);
    }
    dismissListenersBound = true;
  }

  function unbindDismissListeners() {
    if (!dismissListenersBound) return;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('keydown', handleWindowKeydown, true);
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('click', handleOutsideClick);
    }
    dismissListenersBound = false;
  }

  function selectPath(pathStr) {
    currentValue = pathStr;
    inputEl.value = pathStr;
    onChange?.(pathStr);
    panelMode = 'closed';
    renderPanel();
  }

  function renderTreeNodes(nodes, depth = 0, forceExpand = false) {
    const out = [];
    const normalizedCurrent = normalizeCategoryPath(currentValue);

    for (const node of nodes) {
      const hasChildren = Array.isArray(node.children) && node.children.length > 0;
      const isExpanded = forceExpand || expandedPaths.has(node.path);
      const isSelected = normalizedCurrent === node.path;

      const row = el(
        'div',
        {
          className: `cat-tree-row ${isSelected ? 'is-selected' : ''} ${hasChildren ? 'is-branch' : 'is-leaf'}`,
          style: { paddingLeft: `${depth * 16 + 8}px` },
        },
        hasChildren
          ? el(
              'button',
              {
                type: 'button',
                className: 'cat-tree-expander',
                onClick: () => {
                  if (expandedPaths.has(node.path)) {
                    expandedPaths.delete(node.path);
                  } else {
                    expandedPaths.add(node.path);
                  }
                  renderTreeList();
                },
              },
              isExpanded ? '▾' : '▸',
            )
          : el('span', { className: 'cat-tree-dot' }, '•'),
        el(
          'button',
          {
            type: 'button',
            className: 'cat-tree-label-btn',
            title: node.path,
            onClick: () => {
              if (hasChildren) {
                if (expandedPaths.has(node.path)) {
                  expandedPaths.delete(node.path);
                } else {
                  expandedPaths.add(node.path);
                }
                renderTreeList();
              } else {
                selectPath(node.path);
              }
            },
          },
          node.name,
        ),
        hasChildren
          ? el(
              'button',
              {
                type: 'button',
                className: 'cat-tree-pick-branch',
                title: `直接选用「${node.path}」`,
                onClick: () => selectPath(node.path),
              },
              '选用',
            )
          : null,
      );
      out.push(row);

      if (hasChildren && isExpanded) {
        out.push(...renderTreeNodes(node.children, depth + 1, forceExpand));
      }
    }
    return out;
  }

  function renderTreeList() {
    if (!treeListContainer) return;
    clearNode(treeListContainer);
    const fullTree = parsePathsToTree(categoryPaths);
    const trimmedFilter = filterText.trim();
    const tree = trimmedFilter ? filterCategoryTree(fullTree, trimmedFilter) : fullTree;
    if (tree.length === 0) {
      appendChildren(
        treeListContainer,
        el('div', { className: 'cat-tree-empty' }, '未匹配到常用类目，可直接手动输入或点「编辑类目树」新增。'),
      );
      return;
    }
    appendChildren(treeListContainer, ...renderTreeNodes(tree, 0, Boolean(trimmedFilter)));
  }

  function renderPanel() {
    clearNode(panelHost);
    pickerToggleBtn.textContent = panelMode === 'picker' ? '收起类目 ▴' : '选择类目 ▾';
    editorToggleBtn.textContent = panelMode === 'editor' ? '关闭编辑' : '编辑类目树';

    if (panelMode === 'closed') {
      treeListContainer = null;
      unbindDismissListeners();
      return;
    }
    bindDismissListeners();

    if (panelMode === 'picker') {
      const searchInput = el('input', {
        type: 'text',
        className: 'dash-input cat-search-input',
        placeholder: '筛选常用类目（如：车架包 / 手机架 / 头盔 / 测量工具）',
        value: filterText,
        onInput: (e) => {
          filterText = e.target.value;
          renderTreeList();
        },
      });
      treeListContainer = el('div', { className: 'cat-tree-list' });
      renderTreeList();

      appendChildren(
        panelHost,
        el(
          'div',
          { className: 'cat-panel cat-picker-panel' },
          el(
            'div',
            { className: 'cat-picker-bar' },
            searchInput,
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm',
                onClick: () => {
                  const full = parsePathsToTree(categoryPaths);
                  const collectBranches = (nodes) => {
                    for (const n of nodes) {
                      if (n.children?.length) {
                        expandedPaths.add(n.path);
                        collectBranches(n.children);
                      }
                    }
                  };
                  collectBranches(full);
                  renderTreeList();
                },
              },
              '全部展开',
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'dash-btn dash-btn-sm',
                onClick: () => {
                  expandedPaths.clear();
                  renderTreeList();
                },
              },
              '全部收起',
            ),
          ),
          treeListContainer,
        ),
      );
      return;
    }

    // editor 模式：支持单条新增 + 整棵树文本编辑 + 保存/恢复默认
    treeListContainer = null;
    const quickAddInput = el('input', {
      type: 'text',
      className: 'dash-input cat-quick-add-input',
      placeholder: '新增一条路径，例如：自行车/骑行装备/零配件 > 自行车/单车装备 > 自行车尾包',
      value: normalizeCategoryPath(currentValue),
    });

    const textarea = el('textarea', {
      className: 'dash-textarea dash-mono cat-editor-textarea',
      rows: 9,
      value: categoryPaths.join('\n'),
    });

    const statusLine = el(
      'div',
      { className: `cat-editor-status ${editorStatus ? editorStatus.tone : ''}` },
      editorStatus ? editorStatus.text : `当前共 ${categoryPaths.length} 条常用类目路径（每行一条，用 > 分隔层级）`,
    );

    const applyPaths = async (nextPaths, msg) => {
      categoryPaths = nextPaths;
      textarea.value = categoryPaths.join('\n');
      if (onSavePaths) {
        await onSavePaths(categoryPaths);
      } else {
        await saveStoredCategoryPaths(categoryPaths);
      }
      editorStatus = { tone: 'ok', text: msg };
      statusLine.className = 'cat-editor-status ok';
      statusLine.textContent = msg;
    };

    appendChildren(
      panelHost,
      el(
        'div',
        { className: 'cat-panel cat-editor-panel' },
        el('div', { className: 'cat-editor-title' }, '手动编辑常用类目树数据（按「一级 > 二级 > 三级」自动生成树）'),
        el(
          'div',
          { className: 'cat-quick-add-row' },
          quickAddInput,
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              onClick: async () => {
                const { paths: next, added, path } = addPathToList(
                  parseCategoryTreeText(textarea.value),
                  quickAddInput.value,
                );
                if (!path) {
                  statusLine.className = 'cat-editor-status err';
                  statusLine.textContent = '请输入有效的类目路径（用 > 分隔层级）';
                  return;
                }
                await applyPaths(
                  next,
                  added ? `已新增「${path}」并保存到类目树（共 ${next.length} 条）` : `类目树中已存在「${path}」`,
                );
                quickAddInput.value = '';
              },
            },
            '+ 新增条目',
          ),
        ),
        textarea,
        statusLine,
        el(
          'div',
          { className: 'cat-editor-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm dash-btn-primary',
              onClick: async () => {
                const parsed = parseCategoryTreeText(textarea.value);
                if (parsed.length === 0) {
                  statusLine.className = 'cat-editor-status err';
                  statusLine.textContent = '类目树不能为空，请至少保留一条路径';
                  return;
                }
                await applyPaths(parsed, `已保存自定义类目树（共 ${parsed.length} 条），点「选择类目」即可使用`);
              },
            },
            '保存类目树',
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              onClick: async () => {
                await applyPaths(
                  [...DEFAULT_CATEGORY_PATHS],
                  `已恢复内置默认常用类目树（共 ${DEFAULT_CATEGORY_PATHS.length} 条）`,
                );
              },
            },
            '恢复默认',
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'dash-btn dash-btn-sm',
              onClick: () => {
                panelMode = 'picker';
                renderPanel();
              },
            },
            '返回树形选择',
          ),
        ),
      ),
    );
  }

  appendChildren(
    root,
    el('span', { className: 'dash-field-label' }, '目标类目路径'),
    el('div', { className: 'cat-input-row' }, inputEl, pickerToggleBtn, editorToggleBtn),
    panelHost,
  );

  return {
    element: root,
    setValue(nextVal) {
      currentValue = String(nextVal || '');
      inputEl.value = currentValue;
      expandAncestorsFor(currentValue);
      if (panelMode === 'picker') renderTreeList();
    },
    setPaths(nextPaths) {
      if (Array.isArray(nextPaths) && nextPaths.length > 0) {
        categoryPaths = nextPaths.map(normalizeCategoryPath).filter(Boolean);
        if (panelMode === 'picker') renderTreeList();
      }
    },
    close: closePanel,
    destroy: unbindDismissListeners,
  };
}
