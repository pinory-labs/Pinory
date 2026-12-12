# 只读浏览器接入示例

[English](README.md) · **简体中文**

这个示例用来验证浏览器调用是否交给了选中的 App。它不会启动浏览器，也不会访问网站。

1. 把 `app.json`、`index.html` 和 `provider.mjs` 一起放入临时项目的 `.pi/apps/example-browser-provider/`。
2. 保持内置浏览器启用，按[浏览器指南](../../browser.zh-CN.md)启用并选中 **Browser Provider Example**。
3. 调用 `browser_environment`，预期返回 `provider: "example-browser-provider"` 和 `connected: false`。其他浏览器操作会提示工具不受支持。

移除示例前，先切回常用的浏览器提供方。
