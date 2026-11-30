/**
 * ShopPilot 后端服务固定绑定配置（单一真相源）。
 *
 * - 开源仓库默认指向本机开发占位地址；
 * - 使用 `node scripts/build_release.mjs --api https://your-api-host` 打包分发时，
 *   构建脚本会将此处的 API_BASE_URL 与 manifest.json 的 host_permissions 静态锁定为目标生产域名；
 * - 最终用户端界面不提供手动修改后端地址或配对令牌的入口。
 */

export const APP_NAME = 'ShopPilot 商翼工作台';
export const API_BASE_URL = 'http://127.0.0.1:8000';
