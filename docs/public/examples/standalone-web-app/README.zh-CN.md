# 独立 React SPA 迁入样板

[English](README.md) · **简体中文**

源：Pinory 仓库编写的轻清单 1.0.0，MIT。`standalone/` 是先保存的独立版本，使用浏览器 localStorage。`npm ci && npm run build:standalone` 后用静态服务器打开 standalone-dist；路由、表单、清单和 lazy 统计块独立运行。

`src/` 是 Pinory 版，只替换 bridge.ts：通过公开 App Bridge 握手与业务 HTTP API 保存到扩展私有数据。main.tsx、Summary.tsx、布局、CSS、路由和表单不改；新增 app.json 与 http.mjs，使用同一独立 build.mjs 和依赖锁。`npm run build` 后用标准 package-app 工具打包，产物含独立 React 与动态块，不导入宿主 UI/store，不共享宿主 React 实例。

独立版使用 localStorage 保存浏览器数据；Pinory 版使用后端私有数据目录持久化，iframe 保持不含 allow-same-origin 的沙箱。切换视图或重启宿主后，已提交的清单保留。
