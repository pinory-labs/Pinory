import { chmodSync, existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { displayIndexFile, prepareDisplayCatalog } from "../app/core/extension-display-catalog.ts";

const root = resolve(process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url)));
const issues = [];
if (!process.argv[2]) {
  const { indexUiLocales } = await import("./index-ui-locales.mjs");
  await indexUiLocales();
  const { buildPluginPanels } = await import("./build-plugin-panels.mjs");
  await buildPluginPanels();
}

for (const [parent, manifestName] of [["resources/extensions", "plugin.json"], ["resources/apps", "app.json"]]) {
  const directory = join(root, parent);
  if (!existsSync(directory)) continue;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const manifestPath = join(directory, entry.name, manifestName);
    if (!existsSync(manifestPath) || !lstatSync(manifestPath).isFile()) continue;
    const label = `${parent}/${entry.name}/${manifestName}`;
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, ""));
      const packageRoot = join(directory, entry.name);
      prepareDisplayCatalog(packageRoot, manifest);
      // Shipped resources can be installed by a different user than the service.
      const index = join(packageRoot, displayIndexFile);
      if (process.platform !== "win32" && existsSync(index) && (lstatSync(index).mode & 0o777) !== 0o644) {
        chmodSync(index, 0o644);
      }
    } catch (error) {
      issues.push(`${label}: ${error instanceof Error ? error.message : "invalid JSON"}`);
    }
  }
}

if (issues.length) {
  for (const issue of issues) console.error(issue);
  process.exitCode = 1;
} else {
  console.log("Built-in extension display locales verified");
}
