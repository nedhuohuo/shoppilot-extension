/**
 * 千牛发布页跨域素材弹窗（iframe）选图 / 选视频执行引擎
 *
 * 支持两个真实跨域 iframe：
 * 1. 图片选图：https://market.m.taobao.com/app/crs-qn/sucai-selector-ng/index
 *    - 1:1 主图 / SKU 图（realTimeSelect=true&max=1）：直接点击图片卡片即实时回填
 *    - 详情图（realTimeSelect=false&max=100）：勾选多张图片卡片后点击底部「确定」
 * 2. 视频选图：https://sucai.wangpu.taobao.com/videoSelector.htm
 *    - 左侧 Ant Menu 分组切换 + 搜索/卡片勾选 + 点击底部「确认上传」
 *
 * 安全红线：
 * - 严禁使用 innerHTML；
 * - 所有点击均经 safeClick()，绝不触碰保存/提交/发布/上架按钮；
 * - 零主动限流等待，仅按 DOM 状态就绪轮询。
 */

import { setNativeInputValue } from '../../shared/dom_primitives.js';
import {
  compactAssetNameKey,
  normalizeAssetNameKey,
  stripFileExt,
} from './material_diff.js';
import {
  findClickableByText,
  normalizeFolderName,
  normalizeFolderPath,
  safeClick,
} from './adapters/base_adapter.js';

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

function isHiddenNode(el) {
  if (!el) return true;
  if (el.hidden) return true;
  if (el.style?.display === 'none' || el.style?.visibility === 'hidden') return true;
  return false;
}

function normalizeMatchText(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[\s_.\-/\\()（）]+/g, '')
    .trim();
}

function extractFolderCandidates(folderName) {
  const raw = String(folderName || '').trim();
  if (!raw) return [];
  const normPath = normalizeFolderPath(raw);
  const parts = (normPath || raw)
    .split(/[>›»/\\]+/)
    .map((p) => normalizeFolderName(p))
    .filter(Boolean);
  const set = new Set();
  if (parts.length > 0) set.add(parts[parts.length - 1]); // 最末级目录名优先
  const direct = normalizeFolderName(raw);
  if (direct) set.add(direct);
  return [...set];
}

function matchesFolderText(nodeText, candidates) {
  const norm = normalizeFolderName(nodeText);
  if (!norm) return false;
  const cmp = normalizeMatchText(norm);
  return candidates.some((cand) => {
    const candCmp = normalizeMatchText(cand);
    return norm === cand || (candCmp && cmp === candCmp);
  });
}

function cardMatchesTarget(cardInfo, target) {
  const cardName = String(cardInfo.filename || '').trim();
  const cardId = String(cardInfo.remoteId || '').trim();
  const cardUrl = String(cardInfo.remoteUrl || '').trim();
  if (!cardName && !cardId) return false;

  const targetRemoteId = String(target?.remoteId || target?.remote_id || '').trim();
  if (targetRemoteId && cardId && targetRemoteId === cardId) return true;

  const targetUrl = String(target?.remoteUrl || target?.remote_url || '').trim();
  if (targetUrl && cardUrl && targetUrl === cardUrl) return true;

  const names = [target?.remoteName, target?.remote_name, target?.filename]
    .map((n) => String(n || '').trim())
    .filter(Boolean);
  if (names.length === 0 || !cardName) return false;

  const cardStem = stripFileExt(cardName).toLowerCase();
  const cardNorm = normalizeAssetNameKey(cardName);
  const cardCompact = compactAssetNameKey(cardName);

  for (const name of names) {
    if (cardName === name || cardName.includes(name)) return true;
    const stem = stripFileExt(name).toLowerCase();
    if (stem && cardStem && (cardStem === stem || cardStem.includes(stem))) return true;
    const norm = normalizeAssetNameKey(name);
    if (norm && cardNorm && cardNorm === norm) return true;
    const compact = compactAssetNameKey(name);
    if (compact && compact.length >= 3 && cardCompact && cardCompact === compact) return true;
  }
  return false;
}

async function waitUntil(checkFn, timeoutMs, intervalMs) {
  const first = checkFn();
  if (first) return first;
  const deadline = Date.now() + Math.max(10, timeoutMs);
  while (Date.now() < deadline) {
    await sleepMs(intervalMs);
    const val = checkFn();
    if (val) return val;
  }
  return checkFn();
}

// ==================== 1. 图片选图 iframe (sucai-selector-ng) ====================

function readPicCards(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return [];
  const selectors = [
    '.PicList_pic_background__pGTdV',
    '[class*="PicList_pic_background"]',
    '[data-testid="picker-asset-item"]',
  ];
  let nodes = [];
  for (const sel of selectors) {
    try {
      const found = Array.from(doc.querySelectorAll(sel) || []).filter((n) => !isHiddenNode(n));
      if (found.length > 0) {
        nodes = found;
        break;
      }
    } catch {
      // ignore
    }
  }
  return nodes.map((card) => {
    const titleEl =
      card.querySelector?.('.PicList_tip_title__aQfti, [class*="PicList_tip_title"], .PicList_title_wrap__7URR4, [class*="PicList_title_wrap"]');
    const imgEl = card.querySelector?.('img');
    const filename = String(
      card.getAttribute?.('data-filename') ||
        titleEl?.getAttribute?.('title') ||
        titleEl?.textContent ||
        imgEl?.getAttribute?.('alt') ||
        imgEl?.getAttribute?.('title') ||
        '',
    )
      .replace(/\s+/g, ' ')
      .trim();
    const remoteId = String(
      card.getAttribute?.('data-remote-id') ||
        card.getAttribute?.('data-pictureid') ||
        card.getAttribute?.('data-id') ||
        '',
    ).trim();
    const remoteUrl = String(
      card.getAttribute?.('data-url') || imgEl?.getAttribute?.('src') || '',
    ).trim();
    const checkbox = card.querySelector?.('input[type="checkbox"]');
    const clickTarget =
      card.querySelector?.('label') ||
      card.querySelector?.('.PicList_pic_imgBox__c0HXw, [class*="PicList_pic_imgBox"]') ||
      card;
    return {
      card,
      filename,
      remoteId,
      remoteUrl,
      checkbox,
      clickTarget,
    };
  });
}

function getPicListSignature(doc) {
  return readPicCards(doc)
    .slice(0, 12)
    .map((c) => `${c.filename}#${c.remoteId || c.remoteUrl}`)
    .join('|');
}

async function selectPicFolder(doc, folderName, { waitMs, pollMs }) {
  const candidates = extractFolderCandidates(folderName);
  if (candidates.length === 0) return { switched: false, folder: '' };

  const selectedNode = doc.querySelector?.(
    'ul.next-tree .next-tree-node-inner.next-selected, [data-ref="sucai_tu_selector"] .next-selected',
  );
  if (selectedNode && matchesFolderText(selectedNode.textContent || '', candidates)) {
    return { switched: false, alreadySelected: true, folder: normalizeFolderName(selectedNode.textContent || '') };
  }

  const findTreeNode = () => {
    const nodes = Array.from(
      doc.querySelectorAll?.(
        'ul.next-tree li.next-tree-node .next-tree-node-inner, [data-ref="sucai_tu_selector"] .next-tree-node-inner, .next-tree-node-label',
      ) || [],
    );
    return nodes.find((n) => !isHiddenNode(n) && matchesFolderText(n.textContent || '', candidates)) || null;
  };

  let targetNode = findTreeNode();
  if (!targetNode) {
    // 若目标目录折叠或未在虚拟树首屏，尝试用左侧文件夹搜索框定位
    const folderSearch = doc.querySelector?.(
      '.PicGroupList_aside__fp5JR input[role="combobox"], [class*="PicGroupList_aside"] input[placeholder*="文件夹"], input[placeholder*="请输入文件夹名称"]',
    );
    if (folderSearch && !isHiddenNode(folderSearch)) {
      await setNativeInputValue(folderSearch, candidates[0], { settleMs: 30 });
      await sleepMs(pollMs * 2);
      const dropdownOption = Array.from(
        doc.querySelectorAll?.('.next-menu-item, [role="option"]') || [],
      ).find((opt) => !isHiddenNode(opt) && matchesFolderText(opt.textContent || '', candidates));
      if (dropdownOption) {
        const beforeSig = getPicListSignature(doc);
        safeClick(dropdownOption);
        await waitUntil(() => getPicListSignature(doc) !== beforeSig, waitMs, pollMs);
        return { switched: true, folder: candidates[0] };
      }
      targetNode = findTreeNode();
    }
  }

  if (!targetNode) {
    return { switched: false, notFound: true, folder: candidates[0] };
  }

  const beforeSig = getPicListSignature(doc);
  safeClick(targetNode);
  await waitUntil(() => {
    const sigNow = getPicListSignature(doc);
    if (sigNow && sigNow !== beforeSig) return true;
    const nowSel = doc.querySelector?.('ul.next-tree .next-tree-node-inner.next-selected');
    return Boolean(nowSel && matchesFolderText(nowSel.textContent || '', candidates));
  }, waitMs, pollMs);
  return { switched: true, folder: candidates[0] };
}

async function searchPicByKeyword(doc, keyword, { waitMs, pollMs }) {
  const kw = String(keyword || '').trim();
  const searchInput = doc.querySelector?.(
    'span.next-search[data-ref="sucaiTuSelector-search"] input, [class*="AdvancedSearch_AdvancedSearch_main-input"] input, input[placeholder*="搜索图片名称"]',
  );
  if (!searchInput || isHiddenNode(searchInput)) return false;

  const beforeSig = getPicListSignature(doc);
  await setNativeInputValue(searchInput, kw, { settleMs: 25 });
  const searchBtn =
    doc.querySelector?.('span.next-search[data-ref="sucaiTuSelector-search"] button, span.next-search[data-ref="sucaiTuSelector-search"] .next-search-btn') ||
    findClickableByText(doc, [/^搜索$/]);
  if (searchBtn) {
    safeClick(searchBtn);
  } else {
    try {
      const KeyEvt = globalThis.KeyboardEvent || globalThis.Event;
      searchInput.dispatchEvent?.(new KeyEvt('keydown', { key: 'Enter', bubbles: true }));
      searchInput.dispatchEvent?.(new KeyEvt('keyup', { key: 'Enter', bubbles: true }));
    } catch {
      // ignore
    }
  }
  await waitUntil(() => getPicListSignature(doc) !== beforeSig, waitMs, pollMs);
  return true;
}

export async function runSucaiPicPicker(
  doc,
  { folderName = '', targets = [], confirmRequired = false, realTimeSelect = false, maxSelect = 0 } = {},
) {
  const isBrowserEnv = typeof window !== 'undefined';
  const waitMs = isBrowserEnv ? 1800 : 80;
  const pollMs = isBrowserEnv ? 80 : 10;

  if (!doc || typeof doc.querySelector !== 'function') {
    return { ok: false, selectedCount: 0, selected: [], missing: targets, reason: 'picker_doc_unavailable' };
  }

  const folderRes = await selectPicFolder(doc, folderName, { waitMs, pollMs });
  // 等待当前目录卡片列表至少渲染出来（或超时）
  await waitUntil(() => readPicCards(doc).length > 0, waitMs, pollMs);

  const selected = [];
  const missing = [];
  const limit = maxSelect > 0 ? Math.min(maxSelect, targets.length) : targets.length;
  let usedSearch = false;

  for (let i = 0; i < limit; i += 1) {
    const target = targets[i];
    let cards = readPicCards(doc);
    let hit = cards.find((c) => cardMatchesTarget(c, target));

    if (!hit) {
      const searchName = stripFileExt(target?.remoteName || target?.filename || '');
      if (searchName) {
        const searched = await searchPicByKeyword(doc, searchName, { waitMs, pollMs });
        if (searched) {
          usedSearch = true;
          cards = readPicCards(doc);
          hit = cards.find((c) => cardMatchesTarget(c, target));
        }
      }
    }

    if (!hit) {
      missing.push(target);
      continue;
    }

    if (hit.checkbox && !realTimeSelect) {
      if (!hit.checkbox.checked) {
        safeClick(hit.checkbox);
      }
    } else {
      safeClick(hit.clickTarget || hit.card);
    }

    selected.push({
      sha256: String(target?.sha256 || '').toLowerCase(),
      role: target?.role || 'main',
      filename: target?.filename || hit.filename,
      remoteId: hit.remoteId || target?.remoteId || '',
      remoteName: hit.filename || target?.remoteName || target?.filename || '',
      remoteUrl: hit.remoteUrl || target?.remoteUrl || '',
      folderName: folderRes.folder || folderName || '',
    });

    if (realTimeSelect) {
      await sleepMs(isBrowserEnv ? 120 : 10);
      break;
    }
    await sleepMs(isBrowserEnv ? 60 : 5);
  }

  // 多选模式（如详情图）必须点击底部「确定」按钮完成插入
  let confirmed = false;
  if (selected.length > 0 && (confirmRequired || !realTimeSelect)) {
    const footer = doc.querySelector?.('.Footer_contain__g740-, [class*="Footer_contain"]') || doc;
    const confirmBtn = findClickableByText(footer, [/^确定$/, /^确认选择$/, /^确认使用$/, /^插入$/]);
    if (confirmBtn) {
      safeClick(confirmBtn);
      confirmed = true;
      await sleepMs(isBrowserEnv ? 150 : 10);
    }
  }

  // 若使用过搜索且未自动关闭，清理搜索框避免影响后续选择
  if (usedSearch && !realTimeSelect && !confirmed) {
    await searchPicByKeyword(doc, '', { waitMs: Math.min(400, waitMs), pollMs });
  }

  return {
    ok: selected.length > 0 && missing.length === 0,
    selectedCount: selected.length,
    selected,
    missing,
    confirmed,
    folder: folderRes.folder || folderName || '',
    reason:
      selected.length === 0
        ? `在千牛选图弹窗中未匹配到目标图片（目录：${folderName || '当前目录'}）`
        : missing.length > 0
          ? `千牛选图弹窗部分未匹配（已选 ${selected.length} / 缺失 ${missing.length}）`
          : '',
  };
}

// ==================== 2. 视频选图 iframe (videoSelector.htm) ====================

function readVideoCards(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return [];
  const cards = Array.from(
    doc.querySelectorAll('.VideoList--videoItem--keaGP5Z, [class*="VideoList--videoItem"]') || [],
  ).filter((n) => !isHiddenNode(n));

  return cards.map((card) => {
    const titleEl = card.querySelector?.('.VideoList--card-title--EezhJeI, [class*="VideoList--card-title"]');
    const imgEl = card.querySelector?.('img');
    const filename = String(
      card.getAttribute?.('data-filename') ||
        titleEl?.getAttribute?.('title') ||
        titleEl?.textContent ||
        imgEl?.getAttribute?.('title') ||
        imgEl?.getAttribute?.('alt') ||
        '',
    )
      .replace(/\s+/g, ' ')
      .trim();
    const remoteId = String(
      card.getAttribute?.('data-remote-id') || card.getAttribute?.('data-id') || '',
    ).trim();
    const remoteUrl = String(imgEl?.getAttribute?.('src') || '').trim();
    const checkbox = card.querySelector?.('input.next-checkbox-input[type="checkbox"], input[type="checkbox"]');
    const clickTarget =
      card.querySelector?.('label.next-checkbox-wrapper, [class*="VideoList--checkbox"]') ||
      checkbox ||
      card;
    return { card, filename, remoteId, remoteUrl, checkbox, clickTarget };
  });
}

export async function runSucaiVideoPicker(doc, { folderName = '', targets = [] } = {}) {
  const isBrowserEnv = typeof window !== 'undefined';
  const waitMs = isBrowserEnv ? 1800 : 80;
  const pollMs = isBrowserEnv ? 80 : 10;

  if (!doc || typeof doc.querySelector !== 'function') {
    return { ok: false, selectedCount: 0, selected: [], missing: targets, reason: 'video_picker_doc_unavailable' };
  }

  const candidates = extractFolderCandidates(folderName);
  if (candidates.length > 0) {
    const menuItems = Array.from(
      doc.querySelectorAll('ul.ant-menu li.ant-menu-item, [class*="VideoGroupList--menu-item"]') || [],
    ).filter((n) => !isHiddenNode(n));
    const hitGroup = menuItems.find((li) => {
      const nameNode = li.querySelector?.('span.groupName') || li;
      const label = nameNode.getAttribute?.('title') || nameNode.textContent || '';
      return matchesFolderText(label, candidates);
    });
    if (hitGroup && !/ant-menu-item-selected/.test(String(hitGroup.className || ''))) {
      safeClick(hitGroup);
      await sleepMs(isBrowserEnv ? 300 : 15);
    }
  }

  await waitUntil(() => readVideoCards(doc).length > 0, waitMs, pollMs);

  const selected = [];
  const missing = [];
  for (const target of targets) {
    let cards = readVideoCards(doc);
    let hit = cards.find((c) => cardMatchesTarget(c, target));
    if (!hit) {
      const searchInput = doc.querySelector?.(
        'input[placeholder*="搜索视频名称"], [class*="AdvancedSearch_main-input"] input',
      );
      const kw = stripFileExt(target?.remoteName || target?.filename || '');
      if (searchInput && kw) {
        await setNativeInputValue(searchInput, kw, { settleMs: 25 });
        try {
          const KeyEvt = globalThis.KeyboardEvent || globalThis.Event;
          searchInput.dispatchEvent?.(new KeyEvt('keydown', { key: 'Enter', bubbles: true }));
        } catch {
          // ignore
        }
        await sleepMs(isBrowserEnv ? 350 : 15);
        cards = readVideoCards(doc);
        hit = cards.find((c) => cardMatchesTarget(c, target));
      }
    }

    if (!hit) {
      missing.push(target);
      continue;
    }

    if (hit.checkbox && !hit.checkbox.checked) {
      safeClick(hit.checkbox);
    } else if (!hit.checkbox) {
      safeClick(hit.clickTarget || hit.card);
    }

    selected.push({
      sha256: String(target?.sha256 || '').toLowerCase(),
      role: target?.role || 'video',
      filename: target?.filename || hit.filename,
      remoteId: hit.remoteId || target?.remoteId || '',
      remoteName: hit.filename || target?.remoteName || target?.filename || '',
      remoteUrl: hit.remoteUrl || target?.remoteUrl || '',
      folderName: folderName || '',
    });
  }

  let confirmed = false;
  if (selected.length > 0) {
    const confirmBtn = findClickableByText(doc, [/确认上传/, /^确定$/, /^确认使用$/]);
    if (confirmBtn) {
      safeClick(confirmBtn);
      confirmed = true;
      await sleepMs(isBrowserEnv ? 150 : 10);
    }
  }

  return {
    ok: selected.length > 0 && missing.length === 0,
    selectedCount: selected.length,
    selected,
    missing,
    confirmed,
    reason:
      selected.length === 0
        ? `在千牛视频选择弹窗中未匹配到目标视频（目录：${folderName || '当前分组'}）`
        : '',
  };
}
