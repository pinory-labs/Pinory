import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { builtinWorkspaceThemes, resolveWorkspaceThemeVariant } from "../../app/shared/workspace-presentation.ts";
import { parseWorkspaceTheme, workspaceInteractionActions, workspaceThemeAllowsPreferences, workspaceThemeAssetPaths,
  workspaceThemeFileLimit, workspaceThemeAssetLimit, workspaceThemePreviewLimit, workspaceThemeJsonSchema,
  workspaceThemePreferencesSchema, workspaceRegionHasBlock, workspaceThemeName } from "./workspace-theme.ts";
import { workspaceThemeTranslator } from "./workspace-theme-text.ts";
import { readWorkspaceThemeArchive } from "./workspace-theme-archive.ts";
import { parseWorkspaceStylesheet } from "./workspace-theme-styles.ts";
import { WorkspaceThemeValidationError } from "./workspace-theme-validation.ts";
import { pngChunk, wallpaperPng, themeZip } from "../../tests/fixtures/workspace-theme.ts";

test("the published schema, installable examples and builtins use the runtime contract", async () => {
  const read = (path: string) => readFileSync(new URL("../../docs/public/" + path, import.meta.url), "utf8");
  assert.deepEqual(JSON.parse(read("schemas/workspace-theme-v3.schema.json")), workspaceThemeJsonSchema());
  for (const theme of Object.values(builtinWorkspaceThemes)) {
    assert.deepEqual(parseWorkspaceTheme(JSON.stringify(theme)), theme);
    const files: [string, Buffer][] = workspaceThemeAssetPaths(theme).map(path => [path,
      readFileSync(new URL(`../../resources/workspace-themes/${theme.id}/${path}`, import.meta.url))]);
    assert.deepEqual((await readWorkspaceThemeArchive(await themeZip(theme, files))).theme, theme);
  }
  for (const [name, layout, style, assetCount] of [
    ["workbench", "workbench", undefined, 0],
    ["desktop", "desktop", "river.css", 3],
    ["cards", "grid", "field.css", 1],
  ] as const) {
    const theme = parseWorkspaceTheme(read(`examples/workspace-themes/${name}.json`));
    const example = await readWorkspaceThemeArchive(readFileSync(new URL(`../../docs/public/examples/workspace-themes/${name}.zip`, import.meta.url)));
    assert.deepEqual(example.theme, theme);
    assert.equal(example.assets.size, assetCount);
    if (theme.wide?.stylesheet && style) {
      assert.equal(Buffer.from(example.assets.get(theme.wide.stylesheet)!).toString("utf8").trim(),
        read(`examples/workspace-themes/${style}`).trim());
    }
    assert.equal(resolveWorkspaceThemeVariant(theme, false).layout, layout);
    if (name !== "desktop") assert.equal(theme.narrow, undefined);
    else assert.notDeepEqual(theme.narrow?.regions, theme.wide?.regions);
    assert.throws(() => parseWorkspaceTheme(JSON.stringify({ ...theme, name: "伪造\u202e授权按钮" })));
    for (const block of [
      { block: "sessions", display: "inline", limit: 13 },
      { block: "sessions", display: "grid" },
      { block: "sessions", display: "inline", sessionId: "private-session" },
      { block: "changes", action: "approve" },
      { block: "activity", display: "inline" },
    ]) {
      assert.throws(() => parseWorkspaceTheme(JSON.stringify({ ...theme, narrow: { layout: {}, regions: { bottom: [block] } } })));
    }
    assert.throws(() => parseWorkspaceTheme(JSON.stringify({ ...theme, narrow: { layout: {}, regions: { top: Array.from({ length: 9 }, () => ({ block: "project" })) } } })));
    assert.throws(() => parseWorkspaceTheme(JSON.stringify({ ...theme, palettes: [{ id: "a", name: "A", mode: "light", colors: { surface: "url(https://example.invalid)" } }] })));
    assert.throws(() => parseWorkspaceTheme(JSON.stringify(theme).padEnd(workspaceThemeFileLimit + 1)), /48 KiB/);
  }
});

test("invalid uploaded theme archives carry a client-validation error without relabeling file I/O", async () => {
  await assert.rejects(readWorkspaceThemeArchive(Buffer.from("not a ZIP")), WorkspaceThemeValidationError);
  assert.throws(() => parseWorkspaceTheme("{"), WorkspaceThemeValidationError);
  assert.throws(() => parseWorkspaceStylesheet(Buffer.from([0xff])), WorkspaceThemeValidationError);
  await assert.rejects(readWorkspaceThemeArchive("/pinory-test-missing-theme.zip"),
    error => (error as NodeJS.ErrnoException).code === "ENOENT" && !(error instanceof WorkspaceThemeValidationError));
});

test("composition validates coverage and geometry and routes only host-defined selections", () => {
  const raw = readFileSync(new URL("../../docs/public/examples/workspace-themes/cards.json", import.meta.url), "utf8");
  const parse = (theme: unknown) => parseWorkspaceTheme(JSON.stringify(theme));
  const alter = (edit: (manifest: any) => void, error: RegExp) => {
    const manifest = JSON.parse(raw);
    edit(manifest);
    assert.throws(() => parse(manifest), error);
  };
  const imported = parseWorkspaceTheme(raw);
  assert.equal(resolveWorkspaceThemeVariant(imported, false).grid?.initial, "home");
  assert.equal(resolveWorkspaceThemeVariant(imported, true).grid, undefined);
  const independent = parse({ ...imported, wide: undefined, narrow: imported.wide });
  assert.equal(resolveWorkspaceThemeVariant(independent, false).layout, "workbench");
  assert.equal(resolveWorkspaceThemeVariant(independent, true).grid?.initial, "home");
  alter(t => t.wide.layout.grid.initial = "missing", /首页必须/);
  alter(t => t.wide.layout.grid.pages[1].id = "home", /页面 ID 不能重复/);
  alter(t => t.wide.layout.grid.pages[0].cells[0].columns = 3, /超出布局网格/);
  alter(t => t.wide.layout.grid.pages[0].cells[1].row = 1, /格子不能重叠/);
  alter(t => t.wide.layout.grid.pages[0].cells[0].content[0].onSelect.page = "conversation", /目标页面缺少 applications/);
  alter(t => t.wide.layout.grid.pages[0].cells[0].content[1].page = "missing", /当前屏幕已声明的页面/);
  alter(t => t.wide.layout.grid.pages[0].cells[0].content[0].onSelect.menu = "keep", /仅菜单可以/);
  alter(t => t.wide.layout.grid.pages[0].cells[0].content[0].onSelect.command = "curl", /不支持的字段 command/);
  alter(t => t.wide.layout.grid.pages[0].cells[0].content[0].appId = "another-project", /不支持的字段 appId/);
  alter(t => t.wide.layout.grid.pages[1].cells[0].sections[1].content[0].onSelect = { stay: true, page: "conversation" }, /onSelect/);
  alter(t => t.wide.layout.grid.pages[1].cells[0].sections.pop(), /每个内置目录分区必须出现一次/);
  alter(t => t.wide.layout.grid.pages.splice(-1, 1), /缺少宿主视图 settings/);
  alter(t => t.wide.layout.grid.pages[0].cells[0].content.pop(), /页面没有可用入口/);
  alter(t => t.wide.layout.grid.pages[0].cells[0].content.splice(1, 1), /页面没有可用入口/);
  alter(t => t.wide.layout.grid.pages.push({ ...t.wide.layout.grid.pages[2], id: "unreachable" }), /页面没有可用入口/);
});

test("each missing variant uses the complete standard appearance for that screen", async () => {
  const { wide, narrow, previews: _previews, ...manifest } = builtinWorkspaceThemes.desktop;
  const palettes = [{ id: "evening", name: "晚霞", mode: "dark", colors: { surface: "#ffead2" } }];
  const desktopOnly = (await readWorkspaceThemeArchive(await themeZip({ ...manifest, customization: undefined,
    wide: { ...wide, wallpaper: undefined, stylesheet: undefined, density: "compact" }, palettes }))).theme;
  assert.equal(resolveWorkspaceThemeVariant(desktopOnly, false).mode, "dark");
  assert.equal(resolveWorkspaceThemeVariant(desktopOnly, false).colors.surface, "#ffead2");
  assert.equal(resolveWorkspaceThemeVariant(desktopOnly, true).themeId, "standard");
  assert.equal(resolveWorkspaceThemeVariant(desktopOnly, true).mode, "light");
  assert.deepEqual(resolveWorkspaceThemeVariant(desktopOnly, true).colors,
    resolveWorkspaceThemeVariant(builtinWorkspaceThemes.standard, true).colors);
  const phoneOnly = (await readWorkspaceThemeArchive(await themeZip({ ...manifest, customization: undefined, narrow, palettes }))).theme;
  assert.equal(resolveWorkspaceThemeVariant(phoneOnly, false).layout, "workbench");
  assert.equal(resolveWorkspaceThemeVariant(phoneOnly, false).themeId, "standard");
  assert.equal(resolveWorkspaceThemeVariant(phoneOnly, true).mode, "dark");
  assert.equal(resolveWorkspaceThemeVariant(phoneOnly, true).wallpaper, undefined);
});

test("both built-in layouts share the Pinory brand palettes on wide and narrow screens", () => {
  const { standard, desktop } = builtinWorkspaceThemes;
  assert.equal(workspaceThemeName(standard), "pinory默认");
  assert.deepEqual(standard.palettes, desktop.palettes);
  assert.deepEqual(standard.palettes?.map(item => item.id), ["porcelain", "graphite", "morning", "berry"]);
  for (const narrow of [false, true]) {
    assert.equal(resolveWorkspaceThemeVariant(standard, narrow).colors.accent, "#6856d9");
    const settings = { palette: "graphite" };
    const slate = resolveWorkspaceThemeVariant(standard, narrow, settings);
    assert.equal(slate.mode, "dark");
    assert.deepEqual(slate.colors, resolveWorkspaceThemeVariant(desktop, narrow, settings).colors);
  }
});

test("themes localize declared text only, with per-key fallback and no change of identity or rules", () => {
  const ref = (key: string) => ({ $text: key });
  const raw = {
    format: "pinory-workspace-theme", schemaVersion: 3, id: "localized-demo", name: ref("name"),
    localization: { defaultLanguage: "zh-CN", catalogs: {
      "zh-CN": { name: "多语言示例", label: "示例文字" },
      en: { name: "Language demo" },
    } },
    wide: { layout: {}, ui: { looks: {}, panels: { sidebar: { label: ref("label"), children: [
      { node: "text", value: ref("label") },
      { node: "slot", name: "sidebar-lists" },
    ] } } } },
  };
  const parse = (value: unknown) => parseWorkspaceTheme(JSON.stringify(value));
  const theme = parse(raw);
  const translate = workspaceThemeTranslator(theme.localization, "en-US");
  assert.equal(workspaceThemeName(theme, "en-US"), "Language demo");
  assert.equal(workspaceThemeName(theme, "fr"), "多语言示例");
  assert.equal(translate(theme.wide!.ui!.panels.sidebar!.label), "示例文字");
  assert.equal(translate("<img src=x>"), "<img src=x>", "the renderer receives a plain string, never an element");
  assert.equal(workspaceThemeName(theme), "多语言示例");
  assert.equal(theme.id, "localized-demo");
  assert.throws(() => parse({ ...raw, name: ref("missing") }), /未定义的主题文本键/);
  assert.throws(() => parse({ ...raw, localization: undefined }), /未定义的主题文本键/);
  assert.throws(() => parse({ ...raw, id: ref("name") }), /theme.json.id/);
  assert.throws(() => parse({ ...raw, wide: { ...raw.wide, stylesheet: ref("name") } }), /stylesheet/);
  assert.throws(() => parse({ ...raw, localization: { ...raw.localization, defaultLanguage: "en-us" } }), /默认语言包/);
  assert.throws(() => parse({ ...raw, localization: { ...raw.localization, catalogs: { ...raw.localization.catalogs, en: { other: "Extra" } } } }), /默认语言包中定义/);
});

test("layout choices can only adjust declared display geometry for their own screen", () => {
  const theme = builtinWorkspaceThemes.desktop;
  const layout = { wide: { "icon-size": "large", "icon-spacing": "dense" } };
  assert.equal(workspaceThemeAllowsPreferences(theme, { layout }), true);
  assert.equal(resolveWorkspaceThemeVariant(theme, false, { layout }).ui?.looks["shortcut-icon"].iconSize, 44);
  assert.equal(resolveWorkspaceThemeVariant(theme, false, { layout }).ui?.looks["shortcut-list"].gap, 4);
  assert.equal(resolveWorkspaceThemeVariant(theme, false, { layout }).ui?.looks["shortcut-list"].width, 82);
  assert.deepEqual(resolveWorkspaceThemeVariant(theme, true, { layout }).ui, theme.narrow.ui);
  assert.equal(workspaceThemeAllowsPreferences(theme, { layout: { narrow: layout.wide } }), false);
  assert.equal(workspaceThemeAllowsPreferences(theme, { layout: { wide: { "icon-size": "arbitrary" } } }), false);
  assert.equal(workspaceThemePreferencesSchema.safeParse({ layout: { wide: { "icon-size": { iconSize: 512 } } } }).success, false);
  const alter = (looks: unknown, error: RegExp) => {
    const copy = structuredClone(theme);
    (copy.wide.layoutOptions![0].choices[1] as { looks: unknown }).looks = looks;
    assert.throws(() => parseWorkspaceTheme(JSON.stringify(copy)), error);
  };
  alter({ "other-style": { iconSize: 40 } }, /只能调整已声明/);
  alter({ "shortcut-icon": { iconSize: 1000 } }, /iconSize/);
  alter({ "shortcut-icon": { action: "delete", ink: "red" } }, /不支持的字段/);
  const copy = structuredClone(theme);
  const list = copy.wide.ui?.panels.shortcuts?.children[0];
  assert.ok(list?.node === "list" && list.limit === undefined && list.paging === undefined);
  list.paging = { previous: "上一页", next: "下一页" };
  assert.throws(() => parseWorkspaceTheme(JSON.stringify(copy)), /不能与分页|分页列表必须设置每页数量/);
});

test("theme state is declared and cannot hide required routes or combine conflicting list behaviors", () => {
  const verify = (edit: (theme: any) => void, error: RegExp) => {
    const theme = structuredClone(builtinWorkspaceThemes.desktop);
    edit(theme);
    assert.throws(() => parseWorkspaceTheme(JSON.stringify(theme)), error);
  };
  verify(theme => { theme.wide.ui.state = ["other"]; }, /主题存储键未声明/);
  verify(theme => {
    theme.wide.ui.panels.rail.children.find((item: any) => item.node === "list").whenState = { key: "shortcut-positions", exists: true };
  }, /助手栏需要能选择助手/);
  verify(theme => { theme.wide.ui.panels.shortcuts.children[0].scene.edit.step = 65536; }, /step/);
  verify(theme => { theme.wide.ui.panels.shortcuts.children[0].scene.edit.move = "write-position"; }, /事件参数不符/);
  verify(theme => { theme.wide.ui.panels.shortcuts.children[0].children = [{ node: "search", label: "读取输入" }]; }, /不能接管宿主组件或输入/);
  verify(theme => { theme.wide.ui.programs["desktop-move"].body = ["fetch", "https://invalid.example"]; }, /主题规则|programs/);
  verify(theme => { theme.wide.ui.programs["desktop-move"].body = ["var", "draft"]; }, /只能读取已定义/);
  verify(theme => {
    theme.wide.ui.programs.loop = { args: [], body: ["call", "loop"] };
  }, /不能递归/);
  verify(theme => { theme.schemaVersion = 2; }, /schemaVersion/);
});

test("theme card previews are optional and obey archive path, format and size limits", async () => {
  const path = "assets/preview.png", png = wallpaperPng([90, 81, 143]);
  const theme = { format: "pinory-workspace-theme", schemaVersion: 3, id: "test-preview", name: "预览测试",
    wide: { layout: {} }, previews: { wide: path } };
  const read = async (files: [string, Buffer][]) => readWorkspaceThemeArchive(await themeZip(theme, files));
  assert.deepEqual((await read([[path, png]])).assets.get(path), png);
  await assert.rejects(read([]), /缺少资源/);
  await assert.rejects(read([[path, Buffer.from("<svg/>")]]), /预览图必须是有效的静态 PNG/);
  await assert.rejects(read([[path, Buffer.alloc(workspaceThemePreviewLimit + 1)]]), /过大/);
  assert.throws(() => parseWorkspaceTheme(JSON.stringify({ ...theme, previews: { wide: "https://example.test/x.png" } })), /previews\.wide/);
  assert.throws(() => parseWorkspaceTheme(JSON.stringify({ ...theme, previews: { narrow: path } })), /预览需要对应的屏幕布局/);
});

test("a clean manifest is portable, and errors identify the refused field or resource", async () => {
  const manifest = { format: "pinory-workspace-theme", schemaVersion: 3, id: "fresh-shell", name: "清新工作区",
    localization: builtinWorkspaceThemes.desktop.localization };
  const desktop = { ...builtinWorkspaceThemes.desktop.wide, wallpaper: undefined, stylesheet: undefined };
  const read = async (theme: unknown, files?: [string, Buffer][]) => readWorkspaceThemeArchive(await themeZip(theme, files));
  await assert.rejects(read(manifest), /theme\.json：至少声明 wide 或 narrow/);
  await assert.rejects(read({ ...manifest, wide: { ...desktop, layout: {}, desktop: {} } }), /theme\.json\.wide：不支持的字段 desktop/);
  await assert.rejects(read({ ...manifest, schemaVersion: 99, wide: desktop }), /theme\.json\.schemaVersion：应为 3/);
  await assert.rejects(read({ ...manifest, wide: { layout: { ...desktop.layout, chrome: [{ view: "shortcuts", items: ["chat", "chat"], display: "column" }] } } }),
    /快捷入口不能重复/);
  await assert.rejects(read({ ...manifest, narrow: { layout: {}, stylesheet: "styles/phone.css" } },
    [["styles/phone.css", Buffer.from("navigation { display: none }")]]), /styles\/phone\.css：界面样式无效/);

  const palettes = [
    { id: "mint", name: "薄荷", mode: "light", colors: { text: "#152647", accent: "#256C61" }, narrow: { accent: "#193C44" } },
    { id: "moon", name: "月光", mode: "dark", colors: { text: "#ffffff" } },
  ];
  const { theme } = await read({ ...manifest, wide: desktop, narrow: { layout: {} }, palettes });
  assert.equal(resolveWorkspaceThemeVariant(theme, false).composition.windows, true);
  assert.deepEqual(resolveWorkspaceThemeVariant(theme, false).colors, { text: "#152647", accent: "#256C61" });
  assert.deepEqual(resolveWorkspaceThemeVariant(theme, true).colors, { text: "#152647", accent: "#193C44" });
  assert.equal(resolveWorkspaceThemeVariant(theme, true, { palette: "moon" }).mode, "dark");
  await assert.rejects(read({ ...manifest, wide: desktop, palettes: [palettes[0], palettes[0]] }), /不能重复/);
});

test("composed chat and window recipes preserve live host controls and reject unauthorized slots", () => {
  const edit = (change: (theme: any) => void, error: RegExp) => {
    const theme = structuredClone(builtinWorkspaceThemes.desktop);
    change(theme);
    assert.throws(() => parseWorkspaceTheme(JSON.stringify(theme)), error);
  };
  edit(t => t.wide.ui.panels.chat.children.pop(), /chat-composer/);
  edit(t => t.wide.ui.panels.chat.children[2].whenState = { key: "shortcut-positions", exists: true }, /不能隐藏/);
  edit(t => t.wide.ui.panels.chat.children.push({ node: "slot", name: "credentials" }), /credentials|name/);
  edit(t => t.wide.ui.panels.chat.children.push({ node: "slot", name: "chat-history" }), /挂载一次/);
  edit(t => {
    t.wide.ui.panels.composer = { label: "编辑区", children: [
      { node: "slot", name: "composer-input" }, { node: "slot", name: "composer-tools" },
    ] };
  }, /composer-submit/);
  edit(t => t.wide.ui.panels.window.children.pop(), /入口：close/);
  edit(t => t.wide.ui.panels.window.children.splice(t.wide.ui.panels.window.children.findIndex((node: any) => node.filter?.is === "dock"), 1), /键盘操作的停靠/);
  edit(t => {
    const nodes = t.wide.ui.panels.window.children;
    const command = nodes.find((node: any) => node.filter?.is === "dock");
    nodes.pop();
    for (const is of ["close", "minimize"]) nodes.push({ ...command, filter: { field: "type", is } });
  }, /入口：maximize/);
  edit(t => t.wide.ui.panels.window.children.find((node: any) => node.node === "handle").when = { field: "active" },
    /窗口移动把手/);
  edit(t => t.wide.ui.panels["bot-chat"].children.shift(), /入口：directory/);
  edit(t => t.wide.ui.panels["bot-chat"].children[0].children.pop(), /入口：settings/);
});

test("navigation containers compose registered blocks within a bounded tree", () => {
  const agents = { block: "agents", display: "menu" };
  const container = (kind: string, ...children: unknown[]) => ({ container: kind, children });
  const theme = (top: unknown[]) => JSON.stringify({ ...builtinWorkspaceThemes.standard, narrow: { layout: {}, regions: { top } } });
  const layout = [container("row", { block: "project" }, container("column", agents, { block: "changes" }))];
  const parsed = parseWorkspaceTheme(theme(layout));
  assert.deepEqual(parsed.narrow?.regions?.top, layout);
  assert.equal(workspaceRegionHasBlock(parsed.narrow?.regions?.top, "agents"), true);
  assert.equal(workspaceRegionHasBlock(parsed.narrow?.regions?.top, "apps"), false);
  for (const invalid of [
    container("grid", agents),
    container("row"),
    container("row", agents, agents, agents, agents),
    container("row", container("column", container("row", agents))),
    { ...container("row", agents), style: { position: "fixed" } },
    container("row", container("column", { ...agents, agentId: "another-project" })),
  ]) assert.throws(() => parseWorkspaceTheme(theme([invalid])));
});

test("window and menu rules cannot bypass registered event and view boundaries", () => {
  const theme = builtinWorkspaceThemes.desktop;
  const rules = theme.wide.layout.interactions!;
  const validate = (interactions: unknown[]) => parseWorkspaceTheme(JSON.stringify({ ...theme,
    wide: { ...theme.wide, layout: { ...theme.wide.layout, interactions } } }));
  assert.deepEqual(workspaceInteractionActions(rules, "task.activate", { front: true }), ["view.minimize"]);
  assert.deepEqual(workspaceInteractionActions(rules, "window.drop"), ["view.dock"]);
  assert.deepEqual(workspaceInteractionActions(rules, "session.opened"), ["directory.hide", "view.dock"]);
  assert.deepEqual(workspaceInteractionActions(rules, "dock.release", { "manually-opened": true }), ["view.undock", "dock.keep"]);
  for (const invalid of [
    { event: "session.opened", then: ["view.dock"] },
    { event: "task.activate", when: { fact: "expanded", is: true }, then: ["view.focus"] },
    { event: "agent.select", then: ["send.message"] },
    { event: "agent.select", then: ["conversation.open"], agentId: "another-project" },
  ]) assert.throws(() => validate([invalid, ...rules]));
  assert.throws(() => validate(rules.map(rule => rule.event === "task.activate" && !rule.when
    ? { ...rule, then: ["view.minimize"] } : rule)), /必须能打开或恢复窗口/);
  assert.throws(() => validate(rules.map(rule => rule.event === "dock.release"
    ? { ...rule, then: ["dock.hide"] } : rule)), /必须可以弹出/);
});

test("window canvases compose the same scoped blocks without overlapping or inventing targets", () => {
  const theme = builtinWorkspaceThemes.desktop;
  const cell = { row: 1, column: 1, content: [{ block: "projects", display: "list" }] };
  const canvas = { columns: [{ weight: 1 }], rows: ["auto"], cells: [cell] };
  const validate = (value: unknown) => parseWorkspaceTheme(JSON.stringify({ ...theme,
    wide: { ...theme.wide, layout: { ...theme.wide.layout, canvas: value } } }));
  assert.deepEqual(validate(canvas).wide?.layout.canvas, canvas);
  assert.throws(() => validate({ ...canvas, cells: [cell, cell] }), /格子不能重叠/);
  assert.throws(() => validate({ ...canvas, cells: [{ ...cell, column: 2 }] }), /超出布局网格/);
  assert.throws(() => validate({ ...canvas, cells: [{ ...cell, content: [{ block: "projects", display: "list", projectId: "other-project" }] }] }), /不支持的字段 projectId/);
  assert.throws(() => validate({ ...canvas, cells: [{ ...cell, content: [{ block: "link", label: "不可用", page: "other" }] }] }), /必须指向/);
  assert.throws(() => parseWorkspaceTheme(JSON.stringify({ ...theme, wide: { layout: { canvas } } })), /需要浮动窗口/);
});

test("portable ZIPs allow exactly the declared static wallpapers and no external paths", async () => {
  const path = "assets/field.png", png = wallpaperPng([46, 97, 104]);
  const fixture = { ...builtinWorkspaceThemes.desktop, customization: undefined, previews: undefined,
    wide: { ...builtinWorkspaceThemes.desktop.wide, wallpaper: path, stylesheet: undefined } };
  const read = async (manifest: unknown, files: [string, Buffer][] = []) => readWorkspaceThemeArchive(await themeZip(manifest, files));
  assert.deepEqual((await read(fixture, [[path, png]])).assets.get(path), png);
  assert.equal((await read({ ...fixture, narrow: { layout: {}, wallpaper: path } }, [[path, png]])).assets.size, 1);
  await assert.rejects(read(fixture), /缺少资源/);
  await assert.rejects(read(fixture, [[path, png], ["extra.js", Buffer.from("ignored")]]), /未声明/);
  await assert.rejects(read(fixture, [[path, png], ["assets/FIELD.png", png]]), /不安全或重复/);
  await assert.rejects(read(fixture, [[path, Buffer.alloc(workspaceThemeAssetLimit + 1)]]), /过大/);
  await assert.rejects(read(fixture, [[path, Buffer.from("<svg/>")]]), /静态 PNG/);
  await assert.rejects(read(fixture, [[path, png.subarray(0, -1)]]), /静态 PNG/);
  const corruptPixels = Buffer.concat([png.subarray(0, 33), pngChunk("IDAT", Buffer.from("not deflate")), png.subarray(-12)]);
  await assert.rejects(read(fixture, [[path, corruptPixels]]), /静态 PNG/);
  for (const unsafe of ["https://host/image.png", "assets/../secret.png", "assets/badge.svg", "assets/CON.png"]) {
    await assert.rejects(read({ ...fixture, narrow: { layout: {}, wallpaper: unsafe } }));
  }
  const oversized = Buffer.from(png.subarray(16, 29));
  oversized.writeUInt32BE(4097);
  await assert.rejects(read(fixture, [[path, Buffer.concat([png.subarray(0, 8), pngChunk("IHDR", oversized), png.subarray(33)])]]), /尺寸超限/);
});

test("interface styles can paint registered parts but cannot introduce browser CSS or external resources", async () => {
  const path = "styles/shell.css";
  const stylesheet = Buffer.from("/* window */ window { background-color: #183971; border-radius: 12px } titlebar { color: #1c2145 }");
  const { narrow, ...builtin } = builtinWorkspaceThemes.desktop;
  const manifest = { ...builtin, customization: undefined, previews: undefined, wide: { ...builtin.wide, wallpaper: undefined, stylesheet: path } };
  const read = async (files: [string, Buffer][]) => readWorkspaceThemeArchive(await themeZip(manifest, files));
  const result = await read([[path, stylesheet]]);
  assert.deepEqual(parseWorkspaceStylesheet(result.assets.get(path)!), {
    "--workspace-skin-window-background-color": "#183971",
    "--workspace-skin-window-border-radius": "12px",
    "--workspace-skin-titlebar-ink": "#1c2145",
  });
  assert.equal(resolveWorkspaceThemeVariant(result.theme, true).stylesheet, undefined);
  await assert.rejects(read([]), /缺少资源/);
  await assert.rejects(read([[path, stylesheet], ["styles/extra.css", stylesheet]]), /未声明/);
  for (const malicious of [
    '@import "https://example.invalid"; window { background-color: #ffffff }',
    '* { background-color: #ffffff }', 'window { background-color: url(https://example.invalid) }',
    'titlebar { display: none }', 'window { position: fixed }', 'window { border-radius: 1000px }',
    'window { background-color: #ffffff !important }', 'window { border-color: #ffffff; border-color: #000000 }',
  ]) await assert.rejects(read([[path, Buffer.from(malicious)]]), /界面样式无效/);
});

test("templates reject unbound selectors, duplicate slots, arbitrary targets and inaccessible controls", () => {
  const alter = (change: (theme: any) => void, message: RegExp) => {
    const copy = structuredClone(builtinWorkspaceThemes.desktop);
    change(copy);
    assert.throws(() => parseWorkspaceTheme(JSON.stringify(copy)), message);
  };
  alter(t => { delete t.wide.ui; delete t.wide.layoutOptions; }, /需要声明渲染模板/);
  alter(t => t.wide.ui.panels.rail.children.push({ node: "slot", name: "project-management" }), /只能在所属面板挂载一次/);
  alter(t => t.wide.ui.panels.rail.children.push({ node: "list", source: "applications", children: [{ node: "text", value: "示例" }] }), /不提供该数据集/);
  alter(t => t.wide.ui.looks.rail.fill = "url(https://example.invalid)", /fill/);
  alter(t => t.wide.ui.panels.tasks.children[0].children.find((node: { node: string }) => node.node === "list").children[0].target = "arbitrary-object", /target/);
  alter(t => t.narrow.ui.panels.bottom.children.pop(), /底栏缺少 close/);
  alter(t => t.wide.ui.panels.tasks.children.splice(1, 1), /缺少 settings/);
  alter(t => t.wide.ui.panels.settings.children[0].limit = 3, /设置导航缺少入口/);
  alter(t => t.wide.ui.panels.settings.children[0].children[0].when = { field: "active", is: false }, /设置导航缺少入口/);
  alter(t => {
    let node = { node: "text", value: "示例" };
    for (let depth = 0; depth < 25; depth++) node = { node: "box", children: [node] } as unknown as typeof node;
    t.wide.ui.panels.rail.children.push(node);
  }, /界面结构过深/);
});
