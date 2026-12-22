import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { packageTheme } from "../scripts/package-theme.mjs";
import { themeAuthorFiles } from "../scripts/theme-author-kit.mjs";
import { readWorkspaceThemeArchive } from "../resources/extension-runtime/workspace-theme-archive.ts";
import { verificationTemp } from "./verification/context.mjs";

const root = resolve(import.meta.dirname, "..");

test("each built-in theme builds outside the checkout with only its declared UI package and browser libraries", async t => {
  const temp = await mkdtemp(join(verificationTemp(), "pinory-theme-package-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  await cp(join(root, "sdk/theme/@pinory/theme-ui"), join(temp, "node_modules/@pinory/theme-ui"), { recursive: true });
  for (const id of ["desktop", "standard"]) {
    const source = join(root, "resources/themes", id);
    const dir = join(temp, `custom-${id}`);
    await cp(source, dir, { recursive: true, filter: path =>
      path !== join(source, "main.js") && path !== join(source, "main.css") });
    const file = join(dir, "theme.json");
    const manifest = JSON.parse(await readFile(file, "utf8"));
    manifest.id = `custom-${id}`;
    await writeFile(file, JSON.stringify(manifest));
    const result = await build({
      absWorkingDir: dir, entryPoints: ["src/main.jsx"], outdir: ".", nodePaths: [join(root, "node_modules")],
      platform: "browser", format: "esm", jsx: "automatic", bundle: true, minify: true, metafile: true,
    });
    for (const output of Object.values(result.metafile.outputs)) assert.deepEqual(output.imports, []);
    const { theme, assets } = await readWorkspaceThemeArchive(await packageTheme(dir));
    assert.equal(theme.id, manifest.id);
    assert.equal(theme.frontend.sdk, 1);
    assert.match(assets.get(theme.frontend.style).toString(), /\.workbench-toolbar/);
    assert.ok(![...assets.keys()].some(path => /^(src|node_modules)\//.test(path)));
  }
});

test("a theme can use the React page helper with no Pinory navigation or CSS", async () => {
  const result = await build({
    stdin: { resolveDir: root, loader: "jsx", contents: `
      import { ThemePage } from "@pinory/theme-ui";
      new ThemePage().start(() => <main data-pinory-view="conversation"/>);
    ` },
    nodePaths: [join(root, "sdk/theme")], bundle: true, jsx: "automatic", format: "esm", write: false, metafile: true,
  });
  const output = Object.values(result.metafile.outputs)[0];
  const optionalNavigationBytes = output.inputs["sdk/theme/@pinory/theme-ui/navigation.jsx"]?.bytesInOutput ?? 0;
  assert.ok(optionalNavigationBytes < 256, "unused composition components should tree-shake from the bundle");
  assert.equal(result.outputFiles.length, 1);
  assert.doesNotMatch(result.outputFiles[0].text, /workbench-toolbar/);
});

test("the React package has one component entry and ships that entry in the author kit", async () => {
  const manifest = JSON.parse(await readFile(join(root, "sdk/theme/@pinory/theme-ui/package.json"), "utf8"));
  assert.deepEqual(Object.keys(manifest.exports), [".", "./style.css"]);
  const files = await themeAuthorFiles();
  assert.ok(files.has("sdk/theme/@pinory/theme-ui/index.jsx"));
});

test("the author kit builds standalone workspace controls without host sources or unused components", async t => {
  const temp = await mkdtemp(join(verificationTemp(), "pinory-ui-kit-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const ui = "sdk/theme/@pinory/theme-ui/";
  await mkdir(join(temp, ui), {recursive:true});
  for (const [file, source] of await themeAuthorFiles()) {
    if (file.startsWith(ui)) await writeFile(join(temp, file), source);
  }
  const controls = ["WorkspaceSidebar", "AgentNavigation", "ConversationList", "AppsLauncher",
    "WorkspaceTabs", "PanelTabs", "ChatToolbar", "ChatStatistics"];
  const compile = contents => build({
    absWorkingDir: temp, stdin: { contents, resolveDir: temp, loader:"jsx" },
    nodePaths: [join(temp, "sdk/theme"), join(root, "node_modules")],
    bundle: true, platform:"browser", jsx:"automatic", format:"esm", outdir:"dist", metafile:true, write:false,
  });
  const suite = await compile(`export {${controls.join(",")}} from "@pinory/theme-ui";
    import "@pinory/theme-ui/style.css";`);
  assert.deepEqual(suite.metafile.outputs["dist/stdin.js"].exports.toSorted(), controls.toSorted());
  const css = suite.outputFiles.find(file => file.path.endsWith(".css")).text;
  for (const name of ["sidebar-lists", "agent-navigation", "session-item", "app-list-item", "app-tab", "right-panel-tab-close", "chat-topbar"])
    assert.ok(css.includes(`.${name}`), name);
  const single = await compile('export {WorkspaceTabs} from "@pinory/theme-ui";');
  assert.equal(single.outputFiles.length, 1);
  const bundled = single.metafile.outputs["dist/stdin.js"].inputs;
  assert.ok(bundled[`${ui}WorkspaceTabs.tsx`].bytesInOutput > 0);
  for (const control of controls.filter(name => name !== "WorkspaceTabs"))
    assert.equal(bundled[`${ui}${control}.tsx`]?.bytesInOutput ?? 0, 0, control);
});
