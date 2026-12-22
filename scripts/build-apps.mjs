import { readdirSync, existsSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildAppUi } from "./build-app-ui.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const excluded = new Set(["dist", "node_modules", "vendor"]);

// App UIs also import sibling modules, preview entrypoints and static catalogs.
// Use the same source boundary for incremental builds and the development watcher.
export function isAppUiSource(relativePath) {
  const parts = relativePath.replaceAll("\\", "/").split("/");
  return parts.every(part => part && !part.startsWith(".") && !excluded.has(part));
}

function listFiles(directory) {
  if (!existsSync(directory)) return [];
  const files = [];
  const visit = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !isAppUiSource(entry.name)) continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        visit(path);
      }
      else if (entry.isFile()) files.push(path);
    }
  };
  visit(directory);
  return files;
}

function latestModification(files) {
  return files.reduce((latest, file) => {
    try { return Math.max(latest, statSync(file).mtimeMs); } catch { return latest; }
  }, 0);
}

function sharedSourceLatestModification() {
  return latestModification([
    ...listFiles(join(root, "resources/extension-runtime")),
    join(root, "package.json"),
    join(root, "pnpm-lock.yaml"),
    fileURLToPath(import.meta.url),
    join(root, "scripts/build-app-ui.mjs"),
    join(root, "scripts/app-ui-dependencies.mjs"),
  ]);
}

function sourceLatestModification(appRoot, sharedLatest) {
  return Math.max(sharedLatest, latestModification(listFiles(appRoot)));
}

function hasCurrentBuild(appRoot, sharedLatest) {
  const outputFile = join(appRoot, "ui/dist/index.html");
  try {
    return statSync(outputFile).mtimeMs >= sourceLatestModification(appRoot, sharedLatest);
  } catch {
    return false;
  }
}

// Only shipped sources are built by Pinory. Installed Apps ship their own assets.
export async function buildAppUis() {
  const nodeEnv = process.env.NODE_ENV;
  let built = 0;
  try {
    const sharedLatest = sharedSourceLatestModification();
    const appsRoot = join(root, "resources/apps");
    for (const entry of readdirSync(appsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const configFile = join(appsRoot, entry.name, "ui/vite.config.ts");
      if (!existsSync(configFile)) continue;
      const appRoot = join(appsRoot, entry.name);
      if (process.env.PINORY_FORCE_APP_UI_BUILD !== "1" && hasCurrentBuild(appRoot, sharedLatest)) {
        continue;
      }
      await buildAppUi(appRoot);
      built++;
    }
  } finally {
    // Vite sets NODE_ENV when building; preserve the surrounding dev server.
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
  }
  if (built) console.log(`[pinory] Built ${built} changed App UI${built === 1 ? "" : "s"}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildAppUis();
