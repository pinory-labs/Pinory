# Document previews

**English** · [简体中文](document-previews.zh-CN.md)

A preview belongs to a file, not to the window that opened it. Selecting a supported file for preview in Files opens a closable, read-only preview in the auxiliary panel. This covers images, audio/video, HTML, text and Markdown, CSV and logs, PDF, and DOCX. Double-clicking inside Files opens its full view and editing actions. Closing Files leaves the preview open.

In the default theme on a wide screen, opening an app or moving a preview into the main workspace puts the current conversation beside it. You can keep typing the same draft. When the last app or preview leaves the main workspace, the conversation returns there. On a phone, tapping a previewable item in Files opens the right drawer and selects the preview automatically.

If nothing else is selected in the auxiliary panel, it shows Review when the current conversation has file changes and “No content” otherwise. Changes do not interrupt an open preview or chat. You can close the Review tab and reopen it from the file change count in the conversation.

In **Review → Current turn**, the undo arrow beside a file restores its contents from before the agent's first edit or write in that turn. Undo removes a file created in that turn. It works without Git and refuses to overwrite later edits. **Workspace** shows Git changes instead. Undo requires a complete restore point: only ordinary project files up to 1 MiB before and after writing qualify. Shell commands, files outside the project, and older conversations without restore points are not covered. Restore points are available for up to seven days and may expire sooner when the host’s 64 MiB undo cache fills.

A chat file link uses the user's **Open with** choice. If its handler has no matching preview, Pinory delivers the file to the ordinary App instead. Without a default image handler, chat retains its image viewer.

Files and chat history preview PNG, JPEG, GIF, WebP, BMP, SVG, AVIF and ICO in browsers that support those formats. For example, `![Diagram](Attachments/diagram.svg)` in an existing conversation displays the image when the original file is still accessible. SVG previews up to 4 MiB are shown as images without scripts or external resources. Downloading still returns the original file. Browser preview does not change which formats a model can read.

## Provide a renderer

Add `preview` to an existing reference-opening view in `app.json`. Paths are relative to the package. `fileTypes` in `preview` optionally narrows the App's file types. Folders and editing continue to use the main entry. Omitting `preview` preserves the old behavior.

```json
{
  "id": "gallery", "label": "Gallery", "instanceScope": "project",
  "connection": "page", "entry": "./ui/index.html",
  "fileOpenMode": "reference", "fileTypes": ["image/*"],
  "preview": { "entry": "./preview/index.html", "fileTypes": ["image/*"], "placement": "auxiliary", "icon": "image" }
}
```

`preview.icon` is optional and accepts the same named icons as the App's `icon` (for example `document`, `image` or `code`). It belongs to the preview provider and follows the tab when moved. Omit it for a text-only tab, even when the main App has its own icon.

In the preview HTML, load a bundled script with `<script type="module" src="./viewer.js"></script>`. Bundle `onDocumentPreview` from `resources/extension-runtime/document-preview.ts` into that script at build time:

```ts
const image = document.createElement("img");
document.body.append(image);
const stop = onDocumentPreview(({ url, name, active }) => {
  image.alt = name;
  if (image.src !== url) image.src = url;
  // Pause animations or expensive work when active is false.
});
window.addEventListener("pagehide", stop, { once: true });
```

The renderer receives `url`, `name`, `mimeType`, `size`, `locale`, `active` and optional `fragment` / `line`. The URL is read-only and temporary. Do not persist it. Set text through DOM properties. Keep project HTML in a **nested** `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">`; never insert it into the renderer document. The preview has no main-App bridge, session token or write API. Files bundles its own renderer; Markdown and DOCX support load their format handlers only when needed and do not start the Files App backend.

## Open, move and close

From the **main App** UI bridge:

```ts
await client.previewDocument(path, { handler: "self", placement: "auxiliary" });
await client.previewDocument(path, { placement: "workspace" }); // use Open with
await client.openDocument(path);                               // ordinary open/edit
```

When targeting older hosts, check `(await client.capabilities()).capabilities.files.limits?.documentPreview` before calling `previewDocument`. Inside a renderer, `suggestPreviewPlacement("workspace")` from the same preview SDK lets it choose its initial surface after inspecting the file. It is a one-time suggestion; the caller's explicit choice and the user's later moves take precedence.

Themes present the workspace as tabs, windows or mobile pages. Users can move a preview between surfaces without losing its frame, zoom or scroll position. Reopening the same file with the same handler in the same project focuses the existing preview, including its user-chosen position. Hiding or switching tabs sends an inactive context; it does not close the view. Closing the preview releases its document and site URLs. Project/session changes, package invalidation or a lost authorization channel end access. Retry opens a new view after authorization. Previews are not restored on a browser reload and do not start a package backend.

## Static sites and isolation

Link to a file with ordinary Markdown: `[Report](report.html)`. Project chat also recognizes paths such as `dist/en/index.html` in prose or inline code. Clicking uses **Open with**; `src/main.ts:12-18` passes line 12 to the handler. Quote paths containing spaces in backticks and include a directory, e.g. `./my report.html`. Use explicit Markdown links for ambiguous names. Fenced code stays literal; `![Screenshot](shot.png)` embeds an image.

An HTML file opened from chat or Files loads the relative stylesheets, scripts, images, media and fonts referenced in its HTML and CSS. References in stylesheets resolve relative to that stylesheet. Each file is authorized on demand. Uploaded HTML in the project's attachment inbox stays a single-file preview; it cannot load neighboring uploads. No directory scan is needed.

In Files, click a relative link to another HTML page to read it in the same preview, then use Back or Forward. Each destination is checked when opened; a link does not give the page's scripts permission to read the destination. An ordinary HTML link in an old chat works the same way. Responsive sites use the width of the preview: a site may show its mobile layout in the auxiliary panel. Move it to the workspace for a wider view.

To deliver a complete site, especially one using root-relative resources such as `/assets/main.css`, declare its public output and the entry relative to that directory: `[Open site](<pinory-site:dist?entry=en/index.html>)`. From an App, call `client.previewDocument("dist/en/index.html", { siteEntry: "en/index.html" })`. Both use the same contract. No directory names are inferred. For an existing build, Files also offers **Preview as site** to choose its public directory.

Custom HTML renderers can bundle `enableHtmlPreviewNavigation` from `resources/extension-runtime/html-preview-navigation.mjs`. Call `const navigation = enableHtmlPreviewNavigation(iframe, url, ({back, forward, error}) => { /* update controls */ })` before setting `iframe.src`. Bind your controls to `navigation.back()` and `.forward()`; call `.dispose()` when replacing the frame. Keep the renderer URL out of the displayed document.

The browser resolves nested pages, relative assets and root-relative HTML/CSS resource URLs, including stylesheet imports and image candidates, within the declared site. Serving a site does not start an application server. Use a running site for backend APIs, client-side routing or JavaScript that constructs root-relative URLs. The static preview reads UTF-8 HTML and CSS up to 4 MiB each; other assets stream on demand. External web URLs remain external.

Pinory checks file links against the project's saved access mode each time you open them. After changing modes, you can click the original link in an earlier message.

Project links are relative to the Pinory project. In an isolated project, `/workspace/dist` names the project's mounted output; host paths are never searched, mounted or copied. In unrestricted local mode an authorized external site can use an absolute root, e.g. `[Open site](<pinory-site:D:/Sites/demo/dist?entry=en/index.html>)`.

The directory describes the site layout and grants no file permissions. Both the source and the selected handler must be allowed to read the directory and each requested asset. No recursive permission scan runs. Hidden site resources, Git metadata and Pinory internal files cannot be exposed as assets; closing the preview or revoking the matching grant ends access. The sandboxed page can make ordinary browser network requests, independently of the App's background permissions. Do not publish private files alongside public assets.
