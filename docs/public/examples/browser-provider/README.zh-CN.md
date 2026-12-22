# 只读浏览器接入示例

[English](README.md) · **简体中文**

这个示例用来验证浏览器调用是否交给了选中的 App。它不会启动浏览器，也不会访问网站。

1. 按[预览和安装步骤](../../extension-contract.zh-CN.md#构建安装与验收)导入测试项目。保留同目录下的 `app.json`、`index.html`、`provider.mjs` 和 `icon.svg`。
2. 保持内置浏览器启用，按[浏览器指南](../../browser.zh-CN.md)启用并选中 **Browser Provider Example**。
3. 调用 `browser_environment`，预期返回 `provider: "example-browser-provider"` 和 `connected: false`。其他浏览器操作会提示工具不受支持。

移除示例前，先切回常用的浏览器提供方。
