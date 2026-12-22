# 界面语言示例 App

[English](README.md) · **简体中文**

在已安装源码依赖的 Pinory 仓库根目录运行：

```sh
node docs/public/examples/localized-app/build.mjs
```

[预览并安装](../../extension-contract.zh-CN.md#构建安装与验收)生成的 `dist` 目录，再启用应用。成品的浏览器脚本和后端已打包，不依赖宿主源码，也不需要运行 Agent 或 MCP 才能开页面。本例故意用中文作为应用自己的默认语言，以演示独立回退；遵循 Pinory 英语优先约定的新示例应使用英文作为默认语言。

打开 App，输入一段草稿后，切换 Pinory 界面语言，或在 App 内独立选择语言。切换应更新文本，保留草稿。发布包内包含简体中文、英文；法语默认显示中文。可请 Agent 按 [扩展语言约定](../../interface-language.zh-CN.md)在项目数据目录添加 `locales/fr.json`，重开 App 后会读到补译，未翻译的键继续回退。

选择 Français 后也可点击 **补齐缺少的译文**。示例使用项目默认模型，遵守扩展调用模型的权限，并计入模型用量。只翻译未补齐的静态界面文字；生成失败可继续使用原界面，补齐后再点不会再次调用模型。没有模型或数据写入权限时，可以继续使用包内译文。

```json
{
  "language": "fr",
  "sourceVersion": "1",
  "messages": { "title": "Exemple de langue" }
}
```

示例将补译保存在 `.pi/data/app.pinory-localized-example/locales/`，随该扩展的项目数据清理规则处理。无补译时无需修改任何设置。
英文包名只在 `app.json` 的 `name` 写一次。`pinory-locales/zh-CN.json` 的 `display` 定义包名、介绍和 `main` 入口的中文名；`pinory-locales/en.json` 定义英文介绍。两份文件中的 `messages` 给 App 内部使用。构建会保留原始语言文件，宿主导入时会重新生成展示索引。
