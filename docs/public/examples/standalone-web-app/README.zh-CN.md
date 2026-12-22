# 独立 React SPA 迁入样板

[English](README.md) · **简体中文**

源：Pinory 仓库编写的轻清单 1.0.0，MIT。`standalone/` 是先保存的独立版本，使用浏览器 localStorage。`npm ci && npm run build:standalone` 后用静态服务器打开 standalone-dist；路由、表单、清单和 lazy 统计块独立运行。

`src/` 是 Pinory 版，只替换 `bridge.ts`：通过公开 App Bridge 握手与业务 HTTP API 保存到扩展私有数据。组件、布局、CSS、路由和表单不改；新增 `app.json` 与 `http.mjs`，沿用同一构建脚本和依赖锁。在示例目录运行 `npm run build`，再从已装开发依赖的 Pinory 源码根目录运行 `node scripts/package-app.mjs C:/work/standalone-web-app C:/work/checklist-package`，将路径换成实际位置。保留 UI 目录里的动态块和图标，不导入宿主界面或共享宿主 React。

[预览并安装](../../extension-contract.zh-CN.md#构建安装与验收)输出目录后保存一条清单。切换视图或重启宿主，确认后端保存的清单仍在。iframe 保持不含 `allow-same-origin` 的沙箱，见[平台指南](../../app-platform.zh-CN.md)。
