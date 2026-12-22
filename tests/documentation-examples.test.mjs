import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import test from "node:test";
import MarkdownIt from "markdown-it";
import { readAppDeclarations, readAppManifest } from "../app/core/apps/manifest.ts";
import { renderAppLaunchIcon, validateAppIcons } from "../app/core/apps/launch-icon.ts";
import { parseExtensionManifest, readPluginManifest } from "../app/core/plugin-manifest.ts";
import { applyResourceImport, previewResourceImport } from "../app/core/resource-import.ts";
import { readWorkspaceThemeArchive } from "../resources/extension-runtime/workspace-theme-archive.ts";
import { packageTheme } from "../scripts/package-theme.mjs";
import { verificationTemp } from "./verification/context.mjs";

const docs = resolve(import.meta.dirname, "../docs/public");
const markdown = new MarkdownIt();

async function files(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.flatMap(entry => ["node_modules", "dist", ".git"].includes(entry.name) ? []
    : [entry.isDirectory() ? files(join(directory, entry.name)) : [join(directory, entry.name)]]))).flat();
}

async function builtinExample(file, heading) {
  const tokens = markdown.parse(await readFile(join(docs, file), "utf8"), {});
  const start = tokens.findIndex((token, i) => token.tag === "h2" && tokens[i + 1]?.content === heading);
  assert.notEqual(start, -1, `${file}: missing section ${heading}`);
  const end = tokens.findIndex((token, i) => i > start && token.type === "heading_open" && token.tag === "h2");
  return new Map(tokens.slice(start, end < 0 ? undefined : end)
    .filter(token => token.type === "fence").map(token => [token.info, token.content]));
}

async function writeExample(dir, blocks, files) {
  await mkdir(dir, { recursive: true });
  for (const [language, file] of Object.entries(files)) {
    assert.ok(blocks.has(language), `Missing ${language} block for ${file}`);
    await writeFile(join(dir, file), blocks.get(language));
  }
}

test("both author guides yield an installable page App and Skill and a valid theme ZIP", async t => {
  const parent = await realpath(verificationTemp());
  const root = await mkdtemp(join(parent, "pinory-author-docs-"));
  t.after(async () => {
    assert.equal(dirname(await realpath(root)), parent);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  for (const [suffix, app, skill, theme] of [
    ["", "Start with a page", "Write a Skill", "Minimal theme"],
    [".zh-CN", "先做一个纯页面 App", "编写 Skill", "最小可用主题"],
  ]) {
    const projectDir = join(root, suffix ? "zh" : "en");
    const appDir = join(projectDir, "src-app"), skillDir = join(projectDir, "src-skill"), themeDir = join(projectDir, "src-theme");
    await writeExample(appDir, await builtinExample(`apps${suffix}.md`, app), { json: "app.json", html: "index.html", svg: "icon.svg" });
    await writeExample(skillDir, await builtinExample(`extension-contract${suffix}.md`, skill), { markdown: "SKILL.md" });
    await writeExample(themeDir, await builtinExample(`workspace-themes${suffix}.md`, theme), { json: "theme.json", html: "index.html", js: "main.js" });
    const pluginDir = join(projectDir, "src-plugin");
    await cp(join(docs, "examples/scheduled-plugin"), pluginDir, { recursive: true });
    for (const [kind, sourcePath, id] of [["app", appDir, "my-checklist"], ["skill", skillDir, "my-workflow"], ["plugin", pluginDir, "scheduled-example"]]) {
      const options = { projectDir, sourcePath, kind, scope: "project" };
      assert.equal(previewResourceImport(options).id, id);
      const { preview } = await applyResourceImport(options);
      if (kind === "app") await validateAppIcons(preview.targetPath, readAppManifest(preview.targetPath).apps);
    }
    const packaged = await readWorkspaceThemeArchive(await packageTheme(themeDir));
    assert.equal(packaged.theme.frontend.sdk, 1);
    assert.equal(packaged.theme.id, "my-desk");
  }
  const httpSource = join(root, "http-source");
  await cp(join(docs, "examples/http-process-app"), httpSource, { recursive: true });
  await writeFile(join(httpSource, "client.mjs"), "export {};\n");
  const stage = spawnSync(process.execPath, [join(httpSource, "stage.mjs")], { cwd: httpSource, encoding: "utf8" });
  assert.equal(stage.status, 0, stage.stderr || stage.stdout);
  assert.deepEqual((await readdir(join(httpSource, "dist"))).sort(),
    ["app.json", "backend.py", "client.mjs", "icon.svg", "pinory-locales", "ui.html"].sort());
  await mkdir(join(httpSource, "bin"));
  await writeFile(join(httpSource, "bin", "backend-win32-x64.exe"), "fixture");
  const native = spawnSync(process.execPath, [join(httpSource, "stage.mjs"), "dist-native", "--native"], {
    cwd: httpSource, encoding: "utf8",
  });
  assert.equal(native.status, 0, native.stderr || native.stdout);
  const nativeManifest = JSON.parse(await readFile(join(httpSource, "dist-native", "app.json"), "utf8"));
  assert.deepEqual(nativeManifest.serverApis.business.process, { entry: "./bin/backend-{platform}-{arch}{exe}" });
  assert.ok(!(await readdir(join(httpSource, "dist-native"))).includes("backend.py"));
  assert.ok((await readdir(join(httpSource, "dist-native", "bin"))).includes("backend-win32-x64.exe"));
});

test("downloadable theme packages match their sample sources", async () => {
  for (const sample of ["workbench", "desktop", "cards"]) {
    const dir = join(docs, "examples/workspace-themes", sample);
    assert.deepEqual(
      await readWorkspaceThemeArchive(`${dir}.zip`),
      await readWorkspaceThemeArchive(await packageTheme(dir)),
      `${sample}.zip is stale; run node scripts/package-theme.mjs --examples`,
    );
  }
});

test("every documented App declaration and plugin manifest follows the current contracts", async () => {
  const examples = join(docs, "examples");
  for (const file of await files(examples)) {
    try {
      if (basename(file) === "app.json") {
        const packageRoot = dirname(file);
        const manifest = JSON.parse(await readFile(file, "utf8"));
        parseExtensionManifest(manifest, packageRoot, "app");
        const declarations = readAppDeclarations(manifest.apps?.map(view => ({ ...view, label: view.label ?? manifest.name })));
        for (const view of declarations) {
          assert.ok(view.iconAsset, `Missing App icon in ${file}`);
          const icon = resolve(dirname(resolve(packageRoot, view.entry)), view.iconAsset);
          const pathFromPackage = relative(packageRoot, icon);
          assert.ok(pathFromPackage && pathFromPackage !== ".." && !pathFromPackage.startsWith(".." + sep) && !isAbsolute(pathFromPackage),
            "App icon must stay in its package");
          const bytes = await readFile(icon);
          const extension = icon.split(".").at(-1).toLowerCase();
          const contentType = { svg: "image/svg+xml", png: "image/png", webp: "image/webp" }[extension];
          assert.ok(contentType, `Unsupported icon format: ${icon}`);
          await renderAppLaunchIcon("app", { data: bytes, contentType }, 128);
        }
      } else if (basename(file) === "plugin.json") {
        readPluginManifest(dirname(file));
      }
    } catch (error) {
      throw new Error(`${file}: ${error instanceof Error ? error.message : error}`, { cause: error });
    }
  }
});
