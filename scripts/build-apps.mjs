import { readdirSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
// Only shipped sources are built by Pinory. Installed Apps ship their own assets.
export async function buildAppUis() {
  const nodeEnv = process.env.NODE_ENV;
  try {
    const appsRoot = join(root, "resources/apps");
    for (const entry of readdirSync(appsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const configFile = join(appsRoot, entry.name, "ui/vite.config.ts");
      if (existsSync(configFile)) await build({ configFile });
    }
  } finally {
    // Vite sets NODE_ENV when building; preserve the surrounding dev server.
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildAppUis();
