# 文件预览

[English](document-previews.md) · **简体中文**

预览属于文件。在 Files 中选中支持预览的文件，会在辅助栏打开可关闭的只读预览。支持图片、音视频、HTML、文本与 Markdown、CSV、日志、PDF 和 DOCX。双击文件可进入 Files 的完整查看和编辑界面。关闭 Files 不会关掉预览。

默认主题在宽屏上打开 App，或把预览移入主工作区时，当前对话会显示在右侧辅助栏，可以接着写原来的草稿。主工作区里的最后一个 App 或预览关闭、移走后，对话回到主区。在手机的「文件」里点一下可预览的文件，会自动打开右侧抽屉并选中该预览。

打开辅助栏时，如果没有选中其他内容，当前会话有文件改动就直接显示「审核」，没有改动就显示「无内容」。文件改动不会打断正在看的预览或聊天。关闭「审核」标签后，可以点聊天里的文件改动数量重新打开。

在「审核 → 本轮」点文件右侧的撤销箭头，可恢复到 Agent 本轮第一次编辑或写入该文件前的内容。本轮新建的文件会被移除。不要求项目使用 Git；文件后来又有修改时会拒绝撤销。「工作区」单独显示 Git 改动。撤销需要完整的还原记录，只适用于写入前后均不超过 1 MiB 的项目普通文件。命令行修改、项目外文件和没有还原记录的旧对话不在范围内。记录最多可用七天；主机的 64 MiB 撤销缓存满时，会提前淘汰旧记录。

点击聊天里的文件会遵循用户的「打开方式」。所选 App 不支持预览该格式时，仍然按原方式打开；没有指定默认图片 App 时，聊天沿用内置看图器。

文件 App 和聊天历史可以预览浏览器支持的 PNG、JPEG、GIF、WebP、BMP、SVG、AVIF 和 ICO。例如，旧会话中的 `![示意图](Attachments/diagram.svg)` 在原件仍可访问时会直接显示。预览不超过 4 MiB 的 SVG 时不会执行脚本或加载外链资源，下载仍返回原文件。浏览器预览不改变模型能读取的图片格式。

## 给 App 提供预览入口

在 `app.json` 的现有文件引用视图下声明 `preview`。路径相对于包目录。可以用 `preview.fileTypes` 在 App 已声明的格式中选择一部分；文件夹和编辑操作仍用主入口。不声明 `preview` 不影响原来的行为。

```json
{
  "id": "gallery", "label": "Gallery", "instanceScope": "project",
  "connection": "page", "entry": "./ui/index.html",
  "fileOpenMode": "reference", "fileTypes": ["image/*"],
  "preview": { "entry": "./preview/index.html", "fileTypes": ["image/*"], "placement": "auxiliary", "icon": "image" }
}
```

`preview.icon` 可选，和 App 的 `icon` 使用同一组图标名，例如 `document`、`image` 或 `code`。图标由提供预览的扩展指定，移动标签页时保留。不填写就只显示文件名，即使主 App 有自己的图标也不会自动沿用。

在预览 HTML 里用 `<script type="module" src="./viewer.js"></script>` 引入自己的脚本。构建脚本时，将 `resources/extension-runtime/document-preview.ts` 的 `onDocumentPreview` 打入包内：

```ts
const image = document.createElement("img");
document.body.append(image);
const stop = onDocumentPreview(({ url, name, active }) => {
  image.alt = name;
  if (image.src !== url) image.src = url;
  // active 为 false 时暂停动画或耗时工作。
});
window.addEventListener("pagehide", stop, { once: true });
```

入口收到 `url`、`name`、`mimeType`、`size`、`locale`、`active`，以及可选的 `fragment` 和 `line`。URL 只读且随预览关闭而失效，不要保存。展示文本用 DOM 文本属性。展示项目 HTML 时，放在**内层** `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">` 中，不要把项目代码插入预览入口自己的页面。预览拿不到主 App 的通信桥、会话令牌或写入接口。Files 会构建独立预览器；Markdown 和 DOCX 的格式处理器只在需要时加载，不会启动 Files 后台。

## 打开、移动与关闭

下面的代码运行在**主 App 页面**：

```ts
await client.previewDocument(path, { handler: "self", placement: "auxiliary" });
await client.previewDocument(path, { placement: "workspace" }); // 使用用户的打开方式
await client.openDocument(path);                               // 普通打开或编辑
```

兼容旧宿主时，先检查 `(await client.capabilities()).capabilities.files.limits?.documentPreview`。接管文件的预览入口也可以在收到文件信息后，调用同一个预览 SDK 的 `suggestPreviewPlacement("workspace")` 建议初始位置。每个预览只接受一次建议；调用方指定的位置、用户手动移动的位置优先。

工作区可以由主题呈现成标签、窗口或手机页面。用户在辅助栏和工作区之间移动时保留同一个页面、缩放和滚动位置。同项目中用同一 App 再次预览同一文件，会聚焦已有预览，并保持用户选定的位置。切换标签或暂时隐藏时发送不活跃状态，不会销毁视图。真正关闭才释放文件及站点 URL。切换项目或登录会话、扩展失效、授权连接中断均会终止访问；重试时重新检查权限。刷新浏览器不恢复旧预览，打开预览也不会启动扩展后台。

## 静态站点与隔离模式

单个文件可以用普通 Markdown 链接，例如 `[报告](report.html)`。项目聊天也会识别正文和行内代码里的文件路径，例如 `dist/zh-CN/index.html`。点击后使用已有的「打开方式」；`src/main.ts:12-18` 会把起始行 12 传给处理它的 App。含空格的路径请带上目录并用反引号包住，例如 `./我的 报告.html`。有歧义的名称用显式链接。代码块保持原样；`![截图](shot.png)` 表示嵌入图片。

从聊天或文件 App 打开 HTML 时，页面会按需加载 HTML、CSS 中通过相对路径引用的样式表、脚本、图片、音视频和字体。样式表内的引用以该样式表的位置为准，每个文件读取时分别检查权限，不扫描目录。上传到项目附件目录的 HTML 仍按单文件预览，不能加载旁边的其他上传文件。

用文件 App 预览时，点击指向其他 HTML 页面的相对链接，就能在同一个预览标签里翻页、后退和前进。点开下一页时才检查读取权限，网页脚本不能凭链接读取目标文件。旧聊天里的普通 HTML 链接也适用。网页会按预览窗口的宽度排版，在辅助栏可能显示手机版，移到工作区可看更宽的布局。

交付完整站点，尤其是用到 `/assets/main.css` 这类根路径资源时，同时写明公开目录和相对于该目录的入口：`[打开中文首页](<pinory-site:dist?entry=zh-CN/index.html>)`。App 用同一规则：`client.previewDocument("dist/zh-CN/index.html", { siteEntry: "zh-CN/index.html" })`。宿主不猜目录名。已有站点也可以在文件 App 中选择「按站点预览」并指定公开目录。

自定义 HTML 预览器可以打包 `resources/extension-runtime/html-preview-navigation.mjs` 的 `enableHtmlPreviewNavigation`。设置 `iframe.src` 之前调用 `const navigation = enableHtmlPreviewNavigation(iframe, url, ({back, forward, error}) => { /* 更新按钮状态 */ })`，前进和后退按钮分别调用 `navigation.forward()` 和 `.back()`，更换预览框时调用 `.dispose()`。不要把预览器自身的 URL 交给被预览的网页。

站点中的子页面、相对资源，以及 HTML 和 CSS 中从根目录开始的资源地址（包括 CSS 导入和响应式图片）都相对于声明的站点。静态预览不启动应用服务器；需要后端接口、客户端路由或脚本动态构造根路径的应用，应打开实际运行的站点。UTF-8 HTML 和 CSS 每个文件上限 4 MiB，其余资源按需流式读取。外网地址保持原样。

每次点击聊天里的文件链接，Pinory 都会按项目当前已保存的访问模式检查权限。切换模式后，可以直接点原消息里的链接。

项目相对链接以 Pinory 项目目录为准。隔离模式下，`/workspace/dist` 表示该项目挂载的产物目录；不会到宿主搜索、挂载或复制文件。本机无限制模式才可以引用已获授权的项目外目录，例如 `[打开中文首页](<pinory-site:D:/Sites/demo/dist?entry=zh-CN/index.html>)`。

站点目录只描述文件布局，不授予权限。来源与所选处理 App 都须有权读取该目录和实际请求的每项资源，不会递归扫描目录来标记权限。站点不能通过资源请求读取隐藏文件、Git 元数据或 Pinory 内部文件。关闭预览或撤销对应授权后，旧地址失效。沙箱页面仍可像浏览器一样访问外网，这与 App 后台的联网授权无关；不要将私密文件放进站点公开目录。
