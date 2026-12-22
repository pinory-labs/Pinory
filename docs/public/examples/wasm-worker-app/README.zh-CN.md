# Wasm + Dedicated Worker 样板

[English](README.md) · **简体中文**

真实的文本/文件 SHA-256 校验器。计算使用 hash-wasm 4.12.0（MIT，许可证见 vendor），其 SHA-256 Wasm 随 UMD 源码嵌入发行包。只使用单线程 Wasm 和自包含的经典 Blob Dedicated Worker，不依赖 SharedArrayBuffer、浏览器存储或网络。

在示例目录运行 `npm ci` 和 `npm run build`；再从已装开发依赖的 Pinory 源码根目录运行 `node scripts/package-app.mjs C:/work/wasm-worker-app C:/work/worker-package`，将路径换成实际位置。[预览并安装](../../extension-contract.zh-CN.md#构建安装与验收)输出目录，用已知输入核对摘要。界面只连接公开 App Bridge。关闭视图会终止 Worker 并撤销 Blob URL；文件使用 Transferable 发送给 Worker，但仍需要与文件同等规模的内存，本示例不做流式哈希。

来源：https://registry.npmjs.org/hash-wasm/-/hash-wasm-4.12.0.tgz
SHA-512：`+/2B2rYLb48I/evdOIhP+K/DD2ca2fgBjp6O+GBEnCDk2e4rpeXIK8GvIyRPjTezgmWn9gmKwkQjjx6BtqDHVQ==`。仓库样板源码 MIT。
