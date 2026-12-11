import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DASHBOARD_NAV_SPECS,
  getGroupedDashboardNavItems,
} from '../shared/feature_gate.js';
import { ICON_PATHS } from '../shared/icons.js';
import { QUICK_DATE_PRESETS, computeQuickDateRange, detectActiveDatePreset } from '../dashboard/components/analytics_chat.js';
import { createProfitAnalyticsState } from '../dashboard/components/profit_analytics.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readRel = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Phase 1: 3-group navigation removes emojis and preserves admin/feature gating', () => {
  for (const spec of DASHBOARD_NAV_SPECS) {
    assert.doesNotMatch(spec.label, /[\u{1F300}-\u{1FAFF}✨🛡️📊📚💬]/u, `nav label ${spec.key} must not contain raw emoji`);
    assert.ok(ICON_PATHS[spec.icon], `nav icon ${spec.icon} must exist in shared/icons.js`);
  }
  const adminGroups = getGroupedDashboardNavItems({
    authenticated: true,
    user: { role: 'admin' },
    features: {},
  });
  assert.deepEqual(
    adminGroups.map((g) => [g.key, g.items.map((i) => i.key)]),
    [
      ['assets', ['products', 'publications', 'kb']],
      ['ops', ['profit', 'chat']],
      ['system', ['ai', 'admin', 'settings']],
    ],
  );
});

test('Phase 1: dashboard.css and sidepanel.css eliminate all sub-12px font sizes and share primitives.css', () => {
  for (const rel of ['dashboard/dashboard.css', 'sidepanel/sidepanel.css']) {
    const css = readRel(rel);
    assert.doesNotMatch(css, /font-size:\s*(10(?:\.\d+)?|11(?:\.\d+)?)px/, `${rel} must not contain <12px font-size`);
  }
  assert.match(readRel('dashboard/index.html'), /shared\/primitives\.css/);
  assert.match(readRel('sidepanel/index.html'), /shared\/primitives\.css/);
  assert.match(readRel('shared/primitives.css'), /:focus-visible/);
  assert.match(readRel('shared/primitives.css'), /prefers-reduced-motion/);
});

test('Phase 1-3: zero innerHTML across newly added/modified UI modules', () => {
  for (const rel of [
    'shared/icons.js',
    'shared/feature_gate.js',
    'dashboard/dashboard.js',
    'dashboard/components/profit_analytics.js',
    'dashboard/components/analytics_chat.js',
    'dashboard/components/admin_panel.js',
    'sidepanel/sidepanel.js',
    'content/shadow_bar.js',
  ]) {
    assert.doesNotMatch(readRel(rel), /\.innerHTML\s*=/, `${rel} must not assign innerHTML`);
  }
});

test('Phase 2: product detail uses 3-step studio tab order and syncs URL hash', () => {
  const src = readRel('dashboard/dashboard.js');
  const idxCore = src.indexOf("label: '1. 核心档案与 SKU'");
  const idxDam = src.indexOf("label: '2. 图片素材（DAM）'");
  const idxPacks = src.indexOf("label: '3. 平台发布包'");
  assert.ok(idxCore > 0 && idxDam > idxCore && idxPacks > idxDam, 'tabs must follow 1.core -> 2.dam -> 3.packs order');
  assert.match(src, /window\.history\.replaceState\(null,\s*'',\s*nextHash\)/);
  assert.match(src, /dash-prod-title-btn/);
});

test('Phase 2: sidepanel has 3-tab companion switcher and removes API v1 / L1/L2 jargon', () => {
  const src = readRel('sidepanel/sidepanel.js');
  assert.match(src, /className:\s*'sp-tabs'/);
  assert.doesNotMatch(src, /API v1/);
  assert.doesNotMatch(src, /L1\/L2 就绪/);
  assert.match(src, /已完成验证，恢复运行/);
});

test('Phase 2: floating bars stay compact single-row and do not auto-pop drawer without targetHint', () => {
  const sb = readRel('content/shadow_bar.js');
  assert.match(sb, /min-height:\s*36px/);
  assert.match(sb, /flex-wrap:\s*nowrap/);
  assert.match(sb, /:focus-visible/);
  const promo = readRel('content/promo/promo_bar.js');
  assert.doesNotMatch(promo, /if\s*\(!hasShopIdentity\(collector\.getState\(\)\.shop\)\s*\|\|\s*ui\.targetHint\)/);
  const source = readRel('content/datasource/source_bar.js');
  assert.doesNotMatch(source, /if\s*\(!hasShopIdentity\(state\.shop\)\s*\|\|\s*state\.targetHint\)/);
});

test('Phase 3: profit cockpit supports yesterday preset, asc/desc sort, exception filters, and promo tab', () => {
  assert.ok(QUICK_DATE_PRESETS.includes(1));
  const yest = computeQuickDateRange(1, '2026-12-08');
  assert.deepEqual(yest, { startDate: '2026-12-07', endDate: '2026-12-07' });
  assert.equal(detectActiveDatePreset('2026-12-07', '2026-12-07', '2026-12-08'), 1);

  const st = createProfitAnalyticsState();
  assert.equal(st.sortDir, 'desc');
  assert.equal(st.itemFilter, 'all');
  assert.equal(st.promoSummary, null);

  const src = readRel('dashboard/components/profit_analytics.js');
  assert.doesNotMatch(src, /方案\s*C/);
  assert.match(src, /tb_promo_daily_summary\.v1/);
  assert.match(src, /profit-alert-strip/);
});

test('Product detail header stack stretches full width without centering action rows', () => {
  const css = readRel('dashboard/dashboard.css');
  const stackBlock = css.match(/\.dash-detail-head-stack\s*\{[^}]+\}/)?.[0] || '';
  const rowBlock = css.match(/\.dash-detail-head-row\s*\{[^}]+\}/)?.[0] || '';
  const metaBlock = css.match(/\.dash-detail-meta-row\s*\{[^}]+\}/)?.[0] || '';
  assert.match(stackBlock, /align-items:\s*stretch/, 'detail header stack must override .dash-page-header align-items: center');
  assert.match(rowBlock, /width:\s*100%/, 'detail header row must span full width so back button & actions pin to edges');
  assert.match(metaBlock, /width:\s*100%/, 'detail meta row must span full width and align left');
});

test('Core revision SKU editor supports editing and persisting original_price', () => {
  const src = readRel('dashboard/dashboard.js');
  assert.match(src, /el\('th',\s*null,\s*'原价 \(¥\)'\)/, 'core SKU table should render editable 原价 (¥) column');
  assert.match(src, /core-sku-price-input/, 'core SKU table should render original_price input');
  assert.match(src, /source_original_price:\s*parsedOp/, 'saving core revision should sync original_price and source_original_price');
});
