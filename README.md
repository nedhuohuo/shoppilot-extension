# ShopPilot Extension（商翼工作台 · 浏览器扩展）

**ShopPilot** 是一款面向多平台电商运营的 Chrome MV3 浏览器扩展前端，采用「薄前端 + 固定绑定后端 API」架构，通过清晰的 **4 大端到端流程开关** 协同后端服务完成日常运营工作：

1. **数据抓取（`data_capture`）**：淘宝/天猫商品详情采集、小红书/抖音无水印视频归档、商品资料总览（DAM 素材 / SKU / 品牌管理）与品牌知识库工作台。
2. **平台发布（`platform_publish`）**：拼多多 / 淘宝千牛 / 京东三平台两阶段半自动发布（先传商品专属素材目录，再于发布页填表与 Diff 回读；**严禁自动发布/上架**，在售/审核中自动锁定只读）。
3. **AI 聊天（`ai_chat`）**：兼容 OpenAI BYOK 配置、固定 Skill 规范预整理对比卡片（人工逐项确认）、资料库助手、知识库问答与 Dify 同步。
4. **数据分析（`data_analytics`）**：推广/订单/退货数据半自动采集与报表导入、SKU 成本配置与经营利润分析（搭配 AI 聊天解锁 AI 店铺经营分析）。

## 安全与架构特性

- **零构建纯原生 ESM + 零 `innerHTML`**：全量 UI 使用受控 DOM 原语构建，拒绝 HTML 字符串拼接。
- **令牌严格隔离**：用户会话令牌（`Authorization: Bearer`）仅存 `chrome.storage.local` 并只由 Background Service Worker 发送，绝不暴露给任何第三方电商网页 DOM 或 Content Script。
- **固定后端绑定**：通过构建脚本将生产 API 地址静态锁定进扩展包与 `manifest.json`，用户端无需手动配置服务地址或配对口令，登录即用。
- **被动风控熔断**：持续监听滑块、验证码、登录失效与 `429/403` 异常响应，命中立即熔断交由人工处理，绝不自动刷新或绕过。

## 快速开始

### 1. 运行单元测试

```bash
npm test
# 或
node --test tests/*.test.mjs
```

### 2. 构建并一键上传至 NAS 后端（多端统一分发更新）

```bash
# 首次生成固定扩展私钥（已 .gitignore 忽略，保证所有电脑扩展 ID 永久一致）
node scripts/build_release.mjs --generate-key .release-key.pem

# 仅本地构建绑定固定后端 API 的生产扩展包
node scripts/build_release.mjs --api https://your-shoppilot-server.example.com --key-file .release-key.pem

# 打包并直传 NAS 后端（支持从本地 .env.release 读取地址、私钥与管理员凭据）
npm run release -- --changelog "本次更新内容说明"
```

构建产物输出到 `dist/shoppilot-extension/` 及 `dist/shoppilot-extension.zip`（已被 `.gitignore` 忽略）：
- 在 Chrome 地址栏打开 `chrome://extensions/` → 开启「开发者模式」→ 点击「加载已解压的扩展程序」选择 `dist/shoppilot-extension/` 即可使用。
- 已安装插件会在侧边栏与「系统与连接设置」中自动检测 NAS 后端托管的新版本并提示一键下载更新。

### 3. 本地开发联调

开源仓库默认将 `shared/config.js` 指向 `http://127.0.0.1:8000`，可直接加载仓库根目录对接本机运行的 ShopPilot Server。

## 协议

本项目前台扩展采用 [MIT License](./LICENSE) 开源。
