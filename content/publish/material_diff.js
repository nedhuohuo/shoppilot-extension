/**
 * 素材空间全页差异匹配与手动勾选上传纯函数模块（零 DOM / 零副作用）
 *
 * 4 种精准差异状态：
 * - missing_remote : 远端全页无匹配、本地无映射 → defaultSelected: true
 * - deleted_remote : 本地有映射，但远端全页扫描完整完成且未找到 → defaultSelected: true, needsClearMapping: true
 * - changed_local  : 远端存在同名文件，本地当前 sha256 无映射且同目录曾被其他 sha256 占用（或显式标记变更）→ defaultSelected: false
 * - synced         : 已存在（本地映射命中/未全页扫描保守保留，或远端实扫命中同名无冲突标记 reconcilable: true）→ defaultSelected: false
 */

export const MATERIAL_DIFF_STATUS = Object.freeze({
  MISSING_REMOTE: 'missing_remote',
  DELETED_REMOTE: 'deleted_remote',
  CHANGED_LOCAL: 'changed_local',
  SYNCED: 'synced',
});

export const MATERIAL_ROLE_GROUPS = Object.freeze([
  { role: 'main', label: '1:1 主图' },
  { role: 'main_3x4', label: '3:4 主图' },
  { role: 'sku', label: 'SKU 图' },
  { role: 'detail', label: '详情图' },
  { role: 'video', label: '主图视频' },
  { role: 'supplement', label: '空间补充区' },
]);

const ROLE_META_MAP = new Map(MATERIAL_ROLE_GROUPS.map((g) => [g.role, g]));

const DIFF_STATUS_META = Object.freeze({
  [MATERIAL_DIFF_STATUS.MISSING_REMOTE]: {
    status: MATERIAL_DIFF_STATUS.MISSING_REMOTE,
    label: '未上传',
    tone: 'primary',
    hint: '远端目录中未找到，默认勾选上传',
  },
  [MATERIAL_DIFF_STATUS.DELETED_REMOTE]: {
    status: MATERIAL_DIFF_STATUS.DELETED_REMOTE,
    label: '远端已删',
    tone: 'danger',
    hint: '本地有历史映射，但远端全页扫描未找到，默认勾选清理旧映射并补传',
  },
  [MATERIAL_DIFF_STATUS.CHANGED_LOCAL]: {
    status: MATERIAL_DIFF_STATUS.CHANGED_LOCAL,
    label: '内容已更新',
    tone: 'warn',
    hint: '远端已有同名文件但本地内容已变更（sha256 不同），如需覆盖重传请手动勾选',
  },
  [MATERIAL_DIFF_STATUS.SYNCED]: {
    status: MATERIAL_DIFF_STATUS.SYNCED,
    label: '已存在',
    tone: 'ok',
    hint: '远端目录已存在该素材，如需强制重传可手动勾选',
  },
});

export function stripFileExt(name) {
  return String(name || '').trim().replace(/\.[a-z0-9]{2,5}$/i, '');
}

export function normalizeAssetNameKey(name) {
  return stripFileExt(name)
    .toLowerCase()
    .replace(/[-_\s]+/g, '-')
    .trim();
}

export function compactAssetNameKey(name) {
  return stripFileExt(name)
    .toLowerCase()
    .replace(/[-_\s]+/g, '')
    .trim();
}

export function normalizeUrlPath(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    return new URL(raw).pathname.replace(/\/+$/, '').toLowerCase();
  } catch {
    return raw.split('?')[0].toLowerCase();
  }
}

export function normalizeMaterialRole(role) {
  const r = String(role || 'main').trim().toLowerCase();
  if (r === 'main_3_4' || r === 'main3x4' || r === 'main-3x4' || r === 'main_3x4') {
    return 'main_3x4';
  }
  return r || 'main';
}

export function getRoleGroupMeta(role) {
  const norm = normalizeMaterialRole(role);
  return ROLE_META_MAP.get(norm) || { role: norm, label: norm === 'other' ? '其他素材' : `其他 (${norm})` };
}

export function getDiffStatusMeta(status) {
  return (
    DIFF_STATUS_META[status] || {
      status: String(status || ''),
      label: '未知',
      tone: 'neutral',
      hint: '',
    }
  );
}

export function getMaterialItemKey(item) {
  const sha = String(item?.sha256 ?? item?.local_sha256 ?? '').trim().toLowerCase();
  const role = String(item?.role || 'main').trim();
  return `${sha}:${role}`;
}

function toMappingMap(rawMappings) {
  const out = new Map();
  if (!rawMappings) return out;
  if (rawMappings instanceof Map) {
    for (const [k, v] of rawMappings.entries()) {
      const sha = String(v?.sha256 ?? v?.local_sha256 ?? k ?? '').trim().toLowerCase();
      if (!sha || !v) continue;
      out.set(sha, {
        sha256: sha,
        role: String(v.role ?? ''),
        folderName: String(v.folderName ?? v.folder_name ?? ''),
        remoteId: String(v.remoteId ?? v.remote_id ?? ''),
        remoteName: String(v.remoteName ?? v.remote_name ?? v.filename ?? ''),
        remoteUrl: String(v.remoteUrl ?? v.remote_url ?? ''),
      });
    }
    return out;
  }
  const list = Array.isArray(rawMappings)
    ? rawMappings
    : (Array.isArray(rawMappings.mappings)
      ? rawMappings.mappings
      : (Array.isArray(rawMappings.items) ? rawMappings.items : Object.values(rawMappings)));
  for (const m of list) {
    if (!m || typeof m !== 'object') continue;
    const sha = String(m.sha256 ?? m.local_sha256 ?? m.localSha256 ?? '').trim().toLowerCase();
    if (!sha) continue;
    out.set(sha, {
      sha256: sha,
      role: String(m.role ?? ''),
      folderName: String(m.folderName ?? m.folder_name ?? ''),
      remoteId: String(m.remoteId ?? m.remote_id ?? ''),
      remoteName: String(m.remoteName ?? m.remote_name ?? m.filename ?? ''),
      remoteUrl: String(m.remoteUrl ?? m.remote_url ?? ''),
    });
  }
  return out;
}

function normalizeRemoteItem(raw) {
  const filename = String(raw?.filename ?? raw?.remoteName ?? raw?.remote_name ?? raw?.name ?? '').trim();
  const stem = String(raw?.stem ?? stripFileExt(filename)).trim().toLowerCase();
  const normKey = String(raw?.normKey ?? normalizeAssetNameKey(filename)).trim();
  const compactKey = compactAssetNameKey(filename || stem);
  const remoteId = String(raw?.remoteId ?? raw?.remote_id ?? '').trim();
  const remoteUrl = String(raw?.remoteUrl ?? raw?.remote_url ?? '').trim();
  return {
    filename,
    stem,
    normKey,
    compactKey,
    remoteId,
    remoteUrl,
    urlPath: normalizeUrlPath(remoteUrl),
    page: Number(raw?.page || 1),
  };
}

function buildRemoteIndex(remoteItems) {
  const byId = new Map();
  const byUrlPath = new Map();
  const byStem = new Map();
  const byNorm = new Map();
  const byCompact = new Map();
  const list = Array.isArray(remoteItems) ? remoteItems : [];

  for (const raw of list) {
    if (!raw) continue;
    const r = normalizeRemoteItem(raw);
    if (!r.filename && !r.remoteId && !r.stem) continue;
    if (r.remoteId && !byId.has(r.remoteId)) byId.set(r.remoteId, r);
    if (r.urlPath && !byUrlPath.has(r.urlPath)) byUrlPath.set(r.urlPath, r);
    if (r.stem && !byStem.has(r.stem)) byStem.set(r.stem, r);
    if (r.normKey && !byNorm.has(r.normKey)) byNorm.set(r.normKey, r);
    if (r.compactKey && r.compactKey.length >= 3 && !byCompact.has(r.compactKey)) {
      byCompact.set(r.compactKey, r);
    }
  }

  const findByName = (name) => {
    const raw = String(name || '').trim();
    if (!raw) return null;
    const stem = stripFileExt(raw).toLowerCase();
    const norm = normalizeAssetNameKey(raw);
    const compact = compactAssetNameKey(raw);
    if (stem && byStem.has(stem)) return byStem.get(stem);
    if (norm && byNorm.has(norm)) return byNorm.get(norm);
    if (compact && compact.length >= 3 && byCompact.has(compact)) return byCompact.get(compact);
    return null;
  };

  const findForItem = (item, mapping) => {
    if (mapping) {
      if (mapping.remoteId && byId.has(mapping.remoteId)) {
        return byId.get(mapping.remoteId);
      }
      const mUrlPath = normalizeUrlPath(mapping.remoteUrl);
      if (mUrlPath && byUrlPath.has(mUrlPath)) {
        return byUrlPath.get(mUrlPath);
      }
      if (mapping.remoteName) {
        const hit = findByName(mapping.remoteName);
        if (hit) return hit;
      }
    }
    if (item?.filename) {
      return findByName(item.filename);
    }
    return null;
  };

  return { size: list.length, findForItem, findByName };
}

function buildMappingNameIndex(allMappingsMap, targetFolder = '') {
  const byStem = new Map();
  const byNorm = new Map();
  const byCompact = new Map();
  const byRemoteId = new Map();
  const normTargetFolder = String(targetFolder || '').trim();

  const pushTo = (map, key, val) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(val);
  };

  for (const m of allMappingsMap.values()) {
    const mFolder = String(m.folderName || '').trim();
    if (normTargetFolder && mFolder && mFolder !== normTargetFolder) continue;
    if (m.remoteName) {
      const stem = stripFileExt(m.remoteName).toLowerCase();
      const norm = normalizeAssetNameKey(m.remoteName);
      const compact = compactAssetNameKey(m.remoteName);
      pushTo(byStem, stem, m);
      pushTo(byNorm, norm, m);
      if (compact.length >= 3) pushTo(byCompact, compact, m);
    }
    if (m.remoteId) {
      pushTo(byRemoteId, m.remoteId, m);
    }
  }

  const findOtherShaOccupying = (sha, filename, matchedRemote) => {
    const candidates = [];
    const collect = (map, key) => {
      if (key && map.has(key)) candidates.push(...map.get(key));
    };
    if (matchedRemote?.remoteId) collect(byRemoteId, matchedRemote.remoteId);
    for (const nm of [filename, matchedRemote?.filename]) {
      if (!nm) continue;
      collect(byStem, stripFileExt(nm).toLowerCase());
      collect(byNorm, normalizeAssetNameKey(nm));
      const compact = compactAssetNameKey(nm);
      if (compact.length >= 3) collect(byCompact, compact);
    }
    return candidates.find((m) => m.sha256 && m.sha256 !== sha) || null;
  };

  return { findOtherShaOccupying };
}

/**
 * 纯函数：比对本地资料包素材、远端目录实扫清单、以及本地 SQLite 映射，输出每条素材的精准差异状态。
 */
export function computeMaterialDiff(packMaterials, remoteItems, mappingsBySha, options = {}) {
  const materials = Array.isArray(packMaterials) ? packMaterials.filter(Boolean) : [];
  const mapBySha = toMappingMap(mappingsBySha);
  const allMappingsMap = options.allFolderMappings
    ? new Map([...toMappingMap(options.allFolderMappings), ...mapBySha])
    : mapBySha;

  const hasRemoteArray = Array.isArray(remoteItems);
  const scanComplete = Boolean(options.scanComplete);
  const truncated = Boolean(options.truncated);
  const stopped = Boolean(options.stopped);
  const isFullScanReliable = scanComplete && !truncated && !stopped;
  const folderName = String(options.folderName || '').trim();
  const changedShas =
    options.changedShas instanceof Set
      ? new Set(Array.from(options.changedShas, (s) => String(s || '').trim().toLowerCase()))
      : new Set(
          (Array.isArray(options.changedShas) ? options.changedShas : []).map((s) =>
            String(s || '').trim().toLowerCase(),
          ),
        );

  const remoteIdx = buildRemoteIndex(hasRemoteArray ? remoteItems : []);
  const mappingNameIdx = buildMappingNameIndex(allMappingsMap, folderName);

  const items = [];
  const byKey = new Map();
  let missingRemote = 0;
  let deletedRemote = 0;
  let changedLocal = 0;
  let synced = 0;
  let reconcilable = 0;
  let defaultSelectedCount = 0;

  for (const rawItem of materials) {
    const sha = String(rawItem.sha256 ?? rawItem.local_sha256 ?? '').trim().toLowerCase();
    const role = String(rawItem.role || 'main').trim();
    const key = getMaterialItemKey(rawItem);
    const filename = String(rawItem.filename || rawItem.name || '').trim();
    const mapping = sha ? mapBySha.get(sha) || null : null;
    const matchedRemote = hasRemoteArray ? remoteIdx.findForItem(rawItem, mapping) : null;

    let status = MATERIAL_DIFF_STATUS.MISSING_REMOTE;
    let defaultSelected = false;
    let needsClearMapping = false;
    let isReconcilable = false;
    let uncertain = false;
    let conflictingMapping = null;

    if (mapping) {
      if (matchedRemote) {
        status = MATERIAL_DIFF_STATUS.SYNCED;
        defaultSelected = false;
      } else if (isFullScanReliable) {
        status = MATERIAL_DIFF_STATUS.DELETED_REMOTE;
        defaultSelected = true;
        needsClearMapping = true;
      } else {
        // 未执行全页扫描，或扫描被截断/中止：保守保留本地映射
        status = MATERIAL_DIFF_STATUS.SYNCED;
        defaultSelected = false;
        uncertain = Boolean(truncated || stopped);
      }
    } else if (matchedRemote) {
      // 本地当前 sha256 无映射，但远端实扫命中同名文件
      conflictingMapping = mappingNameIdx.findOtherShaOccupying(sha, filename, matchedRemote);
      const explicitChanged = Boolean(rawItem.changedLocal || rawItem.changed_local || (sha && changedShas.has(sha)));
      if (conflictingMapping || explicitChanged) {
        status = MATERIAL_DIFF_STATUS.CHANGED_LOCAL;
        defaultSelected = false;
      } else {
        status = MATERIAL_DIFF_STATUS.SYNCED;
        defaultSelected = false;
        isReconcilable = true;
      }
    } else {
      status = MATERIAL_DIFF_STATUS.MISSING_REMOTE;
      defaultSelected = true;
    }

    if (status === MATERIAL_DIFF_STATUS.MISSING_REMOTE) missingRemote += 1;
    else if (status === MATERIAL_DIFF_STATUS.DELETED_REMOTE) deletedRemote += 1;
    else if (status === MATERIAL_DIFF_STATUS.CHANGED_LOCAL) changedLocal += 1;
    else if (status === MATERIAL_DIFF_STATUS.SYNCED) synced += 1;
    if (isReconcilable) reconcilable += 1;
    if (defaultSelected) defaultSelectedCount += 1;

    const entry = {
      key,
      item: rawItem,
      sha256: sha,
      role,
      normalizedRole: normalizeMaterialRole(role),
      filename,
      status,
      defaultSelected,
      needsClearMapping,
      reconcilable: isReconcilable,
      uncertain,
      remoteItem: matchedRemote,
      mapping,
      conflictingMapping,
    };
    items.push(entry);
    byKey.set(key, entry);
  }

  return {
    items,
    byKey,
    summary: {
      total: items.length,
      missingRemote,
      deletedRemote,
      changedLocal,
      synced,
      reconcilable,
      defaultSelectedCount,
      pendingDiffCount: missingRemote + deletedRemote,
    },
    scanComplete,
    truncated,
    stopped,
    isFullScanReliable,
  };
}

export function buildDefaultSelectedKeys(diffResult) {
  const keys = new Set();
  for (const entry of diffResult?.items || []) {
    if (entry?.defaultSelected && entry.key) {
      keys.add(entry.key);
    }
  }
  return keys;
}

export function buildAllSelectedKeys(diffResult) {
  const keys = new Set();
  for (const entry of diffResult?.items || []) {
    if (entry?.key) {
      keys.add(entry.key);
    }
  }
  return keys;
}

export function groupDiffItemsByRole(diffItems) {
  const buckets = new Map();
  for (const entry of Array.isArray(diffItems) ? diffItems : []) {
    if (!entry) continue;
    const normRole = normalizeMaterialRole(entry.role ?? entry.item?.role);
    if (!buckets.has(normRole)) buckets.set(normRole, []);
    buckets.get(normRole).push(entry);
  }

  const ordered = [];
  const emitted = new Set();
  for (const group of MATERIAL_ROLE_GROUPS) {
    const list = buckets.get(group.role);
    if (list && list.length > 0) {
      ordered.push({ role: group.role, label: group.label, items: list });
      emitted.add(group.role);
    }
  }
  for (const [role, list] of buckets.entries()) {
    if (!emitted.has(role) && list.length > 0) {
      const meta = getRoleGroupMeta(role);
      ordered.push({ role: meta.role, label: meta.label, items: list });
    }
  }
  return ordered;
}

/**
 * 精准计算上传已选文件前需要调用 MATERIAL_MAPPINGS_CLEAR 的 sha256 列表：
 * - 仅包含已勾选且本地确实存在旧映射的 sha256（含 deleted_remote / 手动强行重传的 synced）；
 * - 若勾选了 changed_local 且存在被替换的历史 conflictingMapping，仅当该旧 sha 不再属于当前资料包其他未勾选素材时一并清理；
 * - 绝不误清其他未勾选素材的映射。
 */
export function collectShasToClearForUpload(selectedEntries, mappingsBySha, allPackMaterials = []) {
  const mapBySha = toMappingMap(mappingsBySha);
  const selectedList = Array.isArray(selectedEntries) ? selectedEntries : [];
  const selectedKeySet = new Set(selectedList.map((e) => e?.key).filter(Boolean));

  const uncheckedPackShas = new Set();
  for (const m of Array.isArray(allPackMaterials) ? allPackMaterials : []) {
    const key = getMaterialItemKey(m);
    const sha = String(m?.sha256 || '').trim().toLowerCase();
    if (sha && !selectedKeySet.has(key)) {
      uncheckedPackShas.add(sha);
    }
  }

  const toClear = new Set();
  for (const entry of selectedList) {
    if (!entry) continue;
    const sha = String(entry.sha256 ?? entry.item?.sha256 ?? '').trim().toLowerCase();
    if (sha && mapBySha.has(sha)) {
      toClear.add(sha);
    }
    if (entry.status === MATERIAL_DIFF_STATUS.CHANGED_LOCAL && entry.conflictingMapping?.sha256) {
      const oldSha = String(entry.conflictingMapping.sha256).trim().toLowerCase();
      if (oldSha && mapBySha.has(oldSha) && !uncheckedPackShas.has(oldSha)) {
        toClear.add(oldSha);
      }
    }
  }
  return Array.from(toClear);
}
