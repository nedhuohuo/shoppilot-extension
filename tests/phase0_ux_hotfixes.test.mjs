import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readRel(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('Phase 0: platform_packs folder_name blur only refreshes mappings without full fetchPlatformData overwrite', () => {
  const src = readRel('dashboard/components/platform_packs.js');
  const idx = src.indexOf('packs-folder-input');
  assert.ok(idx > 0, 'should locate packs-folder-input');
  const slice = src.slice(idx, idx + 1400);
  assert.doesNotMatch(slice, /fetchPlatformData\s*\(/, 'folder_name blur must not call fetchPlatformData');
  assert.match(slice, /loadMappings\s*\(/, 'folder_name blur should refresh mappings incrementally');
});

test('Phase 0: dam_gallery syncs uploadRole with activeRole and uses renderSectionedView for single-role tabs', () => {
  const src = readRel('dashboard/components/dam_gallery.js');
  assert.match(src, /activeRole\s*=\s*t\.key;[\s\S]*if\s*\(t\.key\s*!==\s*'all'\)\s*\{[\s\S]*uploadRole\s*=\s*t\.key;/);
  assert.match(src, /activeRole\s*===\s*'all'[\s\S]*\?\s*renderSectionedView\(triggerQuickUpload,\s*triggerFolderUpload\)[\s\S]*:\s*renderSectionedView\(triggerQuickUpload,\s*triggerFolderUpload,\s*activeRole\)/);
});

test('Phase 0: profit_analytics unifies fee & return loss rates to percentage inputs with decimal conversion', () => {
  const src = readRel('dashboard/components/profit_analytics.js');
  assert.match(src, /field:\s*'default_platform_fee_rate'/);
  assert.match(src, /field:\s*'default_return_loss_rate'/);
  assert.match(src, /field:\s*'item_platform_fee_rate'/);
  assert.doesNotMatch(src, /小数，如 0\.006/);
  assert.doesNotMatch(src, /0\.1=按10%成本计损/);
});

test('Phase 0: dify_panel contains zero hardcoded private model numbers like BCT0212', () => {
  const src = readRel('dashboard/components/dify_panel.js');
  assert.doesNotMatch(src, /BCT0212/);
});

test('Phase 0: admin_panel search input updates list incrementally without rebuilding full host', () => {
  const src = readRel('dashboard/components/admin_panel.js');
  const idx = src.indexOf('搜索用户名 / 显示名 / 租户 ID');
  assert.ok(idx > 0);
  const slice = src.slice(idx, idx + 300);
  assert.match(slice, /renderUserList\s*\(\)/);
  assert.doesNotMatch(slice, /draw\s*\(\)/);
});

test('Phase 0: sidepanel disconnected card renders exactly one retry button', () => {
  const src = readRel('sidepanel/sidepanel.js');
  const start = src.indexOf('function renderDisconnectedGuide()');
  const end = src.indexOf('export function renderSocialVideoCard');
  const slice = src.slice(start, end);
  const matches = slice.match(/重新检测/g) || [];
  assert.equal(matches.length, 1, 'disconnected guide should only render one retry button');
});

test('Phase 0: dashboard fixes selectedCoreId routeKey and forwards include_pending in analytics chat', () => {
  const src = readRel('dashboard/dashboard.js');
  assert.match(src, /state\.selectedCoreId \|\| ''/);
  assert.doesNotMatch(src, /state\.coreId \|\| ''/);
  const chatIdx = src.indexOf('sendSw(MSG.ANALYTICS_CHAT,');
  assert.ok(chatIdx > 0);
  const slice = src.slice(chatIdx, chatIdx + 320);
  assert.match(slice, /include_pending:\s*Boolean\(state\.profit\?\.includePending\)/);
});

test('Phase 0: shared/tokens.css defines previously missing semantic CSS variables', () => {
  const css = readRel('shared/tokens.css');
  for (const token of ['--sp-ink', '--sp-surface-soft', '--sp-border-strong', '--sp-accent']) {
    assert.match(css, new RegExp(`${token}\\s*:`), `${token} must be defined in shared/tokens.css`);
  }
});
