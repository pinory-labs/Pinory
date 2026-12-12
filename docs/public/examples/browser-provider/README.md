# Read-only browser provider

**English** · [简体中文](README.zh-CN.md)

This example verifies that Pinory routes a browser call to the selected app. It does not launch a browser or visit a website.

1. Copy `app.json`, `index.html` and `provider.mjs` together into `.pi/apps/example-browser-provider/` in a disposable project.
2. Keep the bundled Browser enabled. Enable and select **Browser Provider Example** as described in the [browser guide](../../browser.md).
3. Call `browser_environment`. Expect `provider: "example-browser-provider"` and `connected: false`. Other browser operations return an unsupported-tool error.

Switch back to your usual provider before removing the example.
