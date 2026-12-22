import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WorkspaceThemeResources } from "./workspace-theme-resources.ts";
import { buffer } from "node:stream/consumers";
import { parseWorkspaceTheme, reservedWorkspaceThemeIds, workspaceThemeName } from "../../resources/extension-runtime/workspace-theme.ts";
import { readWorkspaceThemeArchive, type WorkspaceThemePackage } from "../../resources/extension-runtime/workspace-theme-archive.ts";
import { writeWorkspaceThemeZip } from "./platform/workspace-theme-zip.ts";
import { distributionManifest } from "../../resources/extension-runtime/package-contract.ts";
import { themeZip,testFrontend,pageFiles } from "../../tests/fixtures/workspace-theme.ts";
import { builtinWorkspaceThemes } from "../shared/workspace-presentation.ts";
import type { ResourceOrigin } from "./resource-origin.ts";

function packageWith(id: string, stylesheet = "body { color: red; }\n"): WorkspaceThemePackage {
  const theme = parseWorkspaceTheme(JSON.stringify({
    format: "pinory-workspace-theme", schemaVersion: 4, id, name: id,
    frontend: {...testFrontend, style:"styles/main.css"},
  }));
  return { theme, assets: new Map([...pageFiles(),["styles/main.css", Buffer.from(stylesheet)]]) };
}

const market: ResourceOrigin = {
  marketId: "market-a", marketUrl: "https://store.example", packageId: "publisher/theme-a", publisherId: "publisher",
};

test("the same theme and translations ship on disk and in the frontend", () => {
  const resources = new WorkspaceThemeResources();
  assert.deepEqual([...reservedWorkspaceThemeIds].sort(), Object.keys(builtinWorkspaceThemes).sort());
  for (const [id, theme] of Object.entries(builtinWorkspaceThemes)) {
    assert.deepEqual(resources.get(`system/${id}`)?.theme, theme);
  }
});

test("a project theme picks up a new language file without changing its manifest, including marketplace round trips", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-catalogs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const resources = new WorkspaceThemeResources({ system: join(root, "system"), global: join(root, "global"), project: root });
  const directory = join(root, "demo"), locales = join(directory, "locales");
  mkdirSync(locales, { recursive: true });
  const source = { format: "pinory-workspace-theme", schemaVersion: 4, id: "demo", name: { $text: "title" },
    localization: { defaultLanguage: "en" }, frontend:testFrontend };
  for(const [file,bytes] of pageFiles())writeFileSync(join(directory,file),bytes);
  writeFileSync(join(directory, "theme.json"), JSON.stringify(source));
  writeFileSync(join(locales, "en.json"), '{"title":"Desk"}');
  assert.equal(workspaceThemeName(resources.get("project/demo")!.theme, "de-AT"), "Desk");
  writeFileSync(join(locales, "de.json"), '{"title":"Schreibtisch"}');
  const pkg = resources.export("project/demo")!;
  assert.equal(workspaceThemeName(pkg.theme, "de-AT"), "Schreibtisch");
  const manifest = distributionManifest.parse({ schemaVersion: 2, id: "publisher/demo", kind: "theme", entry: "theme.json",
    name: "Desk", extensionId: "demo", version: "1.0.0", requirements: { version: 1,
      environments: [{ platforms: ["linux"], modes: ["project-isolated"] }] } });
  const zip = writeWorkspaceThemeZip(pkg, manifest);
  const verified = await readWorkspaceThemeArchive(await buffer(zip.stream), manifest);
  assert.equal(verified.fileCount, 6);
  assert.equal(zip.expandedBytes, verified.expandedBytes);
  const installed = resources.install(verified, "global", "1.0.0", market);
  assert.deepEqual(JSON.parse(readFileSync(join(root, "global/demo/theme.json"), "utf8")).localization, source.localization);
  const archive = writeWorkspaceThemeZip(resources.export(installed.key)!);
  assert.deepEqual((await readWorkspaceThemeArchive(await buffer(archive.stream))).theme, pkg.theme);
  await assert.rejects(readWorkspaceThemeArchive(await themeZip(source, [["locales/de.json", Buffer.from("{}")]])), /默认语言包/);
  await assert.rejects(readWorkspaceThemeArchive(await themeZip(source, [["locales/en.json", Buffer.from([0xff])]])), /UTF-8/);
  await assert.rejects(readWorkspaceThemeArchive(await themeZip(pkg.theme, [["locales/en.json", Buffer.from("{}")]])), /locales\//);
  writeFileSync(join(locales, "de.json"), '{"unknown":"Unexpected"}');
  assert.equal(resources.get("project/demo"), undefined);
});

test("theme resources stay in their requested layer and replace only the same source", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-resources-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const resources = new WorkspaceThemeResources({
    system: join(root, "system"), global: join(root, "global"), project: join(root, "project", ".pi", "themes"),
  });
  const global = resources.install(packageWith("demo"), "global", "1.0.0", market);
  assert.throws(() => resources.install(packageWith("desktop"), "project"), /内置主题/);
  assert.equal(global.layer, "global");
  assert.deepEqual(resources.list().map(item => item.key), ["global/demo"]);
  assert.equal(resources.readAsset(global.key, "styles/main.css")?.toString(), "body { color: red; }\n");
  assert.equal(resources.export(global.key)?.theme.id, "demo");
  assert.equal(resources.install(packageWith("demo", "body { color: green; }\n"), "project").key, "project/demo");
  assert.throws(() => resources.install(packageWith("demo", "body { color: blue; }\n"), "global", "1.1.0", market), /确认覆盖/);
  const next = resources.install(packageWith("demo", "body { color: blue; }\n"), "global", "1.1.0", market, global.key);
  assert.equal(next.version, "1.1.0");
  assert.equal(resources.readAsset(next.key, "styles/main.css")?.toString(), "body { color: blue; }\n");
  assert.deepEqual(resources.list().map(item => item.key), ["global/demo", "project/demo"]);
});

test("theme asset reads reject symlinks and damaged packages remain visible but unusable", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-resources-links-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const resources = new WorkspaceThemeResources({
    system: join(root, "system"), global: join(root, "global"), project: join(root, "project"),
  });
  const installed = resources.install(packageWith("linked-theme"), "project");
  const directory = join(root, "project", "linked-theme");
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "main.css"), "body { color: blue; }\n");
  rmSync(join(directory, "styles"), { recursive: true });
  symlinkSync(outside, join(directory, "styles"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(resources.readAsset(installed.key, "styles/main.css"), undefined);
  assert.equal(readFileSync(join(outside, "main.css"), "utf8"), "body { color: blue; }\n");

  mkdirSync(join(root, "global", "damaged"), { recursive: true });
  writeFileSync(join(root, "global", "damaged", "theme.json"), "{}");
  assert.deepEqual(resources.list().find(item => item.key === "global/damaged"), { key: "global/damaged", layer: "global" });
});

test("a market origin cannot be forged by a local replacement", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-resources-origin-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const resources = new WorkspaceThemeResources({
    system: join(root, "system"), global: join(root, "global"), project: join(root, "project"),
  });
  const installed = resources.install(packageWith("owned"), "global", "1.0.0", market);
  assert.throws(() => resources.install(packageWith("owned"), "global", "1.1.0", {
    ...market, packageId: "publisher/other",
  }, installed.key), /其他来源/);
  assert.equal(resources.get(installed.key)?.version, "1.0.0");
});

test("a symlinked layer parent is neither listed nor used as an install destination", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-resources-parent-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const outside = join(root, "outside");
  const link = join(root, "project");
  mkdirSync(outside);
  symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
  const resources = new WorkspaceThemeResources({
    system: join(root, "system"), global: join(root, "global"), project: join(link, ".pi", "themes"),
  });
  assert.deepEqual(resources.list(), []);
  assert.throws(() => resources.install(packageWith("escape"), "project"), /普通目录/);
});
