# ShopPilot Extension 前端工程与协作规范（AGENTS.md）

本仓库为 **ShopPilot（商翼工作台）开源 Chrome MV3 浏览器扩展前端**（`nedhuohuo/shoppilot-extension`），采用「薄前端 + 固定绑定后端 API」架构。所有开发与发版必须严格遵守以下规范：

## 1. Git 分支与协作规范（强制前置动作）
- **每次开始新功能开发或修复前，必须先拉取最新分支**：
  - 本仓库确认位于 `main` 分支并执行 `git pull --ff-only`；
  - 若涉及前后端联调，同时检查并拉取后端仓 `shoppilot-server` 对应开发分支（如 `feature/tb-material-collector`）的最新代码，确认工作区干净后再动手。

## 2. 安全与架构红线
- **零构建纯原生 ESM + 零 `innerHTML`**：全量 UI 使用 `shared/dom_primitives.js`（`el()` / `clearNode()`）构建，严禁 `innerHTML` 赋值或 HTML 字符串拼接。
- **令牌严格隔离**：用户会话令牌（`Authorization: Bearer`）仅存于 `chrome.storage.local` 并只由 `background/service_worker.js` 发出；Dashboard 与 Sidepanel 严禁直接 `fetch` 后端接口，Content Script 绝不接触任何令牌。
- **固定后端绑定与私密隔离**：源码中 `shared/config.js` 仅保留 `http://127.0.0.1:8000` 开发占位；生产域名、管理员凭据与签名私钥只通过本地 `.env.release`（已 `.gitignore`）或命令行参数传入，**严禁提交进本开源仓库**。
- **严禁自动发布/上架 & 保留被动风控熔断**：遵循与后端一致的发布安全红线与风控熔断边界。

## 3. 打包与上传 NAS 发版流程
- 打包并直传 NAS 后端：`npm run release -- --changelog "本次更新说明"`（调用 `scripts/build_release.mjs --upload`，自动读取被 `.gitignore` 忽略的 `.env.release` 或命令行参数）。
- 首次生成固定扩展签名私钥（保证所有电脑扩展 ID 永久一致）：`node scripts/build_release.mjs --generate-key .release-key.pem`。

## 4. 提交前验收
- 每次提交前须确保 `node --test tests/*.test.mjs` 全部通过。
