# 在 App Worker 中运行 WASI 模块

**简体中文** · [English](README.md)

Text Workbench 是一个小型文本编辑器，用来演示通用做法：App iframe 读取包内资源，把字节传给经典 Blob Worker，并在同一个 WASI Preview 1 实例上反复调用。模块只读写内存文件描述符；真实文件的打开和保存通过 [Pinory 文件接口](../../app-platform.zh-CN.md#文件)。示例把 ASCII 字母 `a-z` 转成大写，其余 UTF-8 字节原样保留。

在已安装开发依赖的 Pinory 源码中进入本示例目录，运行 `npm ci` 和 `npm run build`。`dist/` 就是可安装包，可在测试项目中[预览并安装](../../extension-contract.zh-CN.md#构建安装与验收)。构建会把 shim 打进自包含的经典 Worker，并把 `uppercase.wat` 编译为单独的 `application/wasm` 资源。安装后的 App 不需要编译器、Node 依赖、站外 URL 或可写的浏览器存储。

限制网络速度，可以看到下载进度，以及下载完成后单独的初始化阶段。故意让 WASM 请求失败，再点 **Retry engine**，可以不关编辑器直接重试。示例使用[浏览器计算](../../app-platform.zh-CN.md#浏览器计算)中介绍的可选包内资源加载器。

在支持[受管文件操作](../../app-platform.zh-CN.md#大文件)的 Core 上打开项目中的 `.txt` 文件，连续转换两次再保存。用另一个编辑器修改原件，再从 App 保存：原件不应被覆盖，草稿应留在界面上。先取消一次「另存」，再另存到新路径；成功后继续「保存」，应只更新新文件。切走再返回，确认草稿还在；关闭后重新打开，确认已保存的内容仍在。示例编辑器将文本留在内存里，最多编辑 15 MiB；这是编辑器限制，不是 Pinory 文件传输限制。示例不承诺浏览器重启后找回草稿。

不同 App 可选与自身模块匹配的 WASI 实现。示例的 shim 只实现 Preview 1 的一部分，需要按模块实际导入的接口验证。对外声明支持前，请在目标浏览器和部署环境重复验收。宿主约定和限制见[浏览器计算](../../app-platform.zh-CN.md#浏览器计算)。
