import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "vite";
import { appUiDependencies } from "./app-ui-dependencies.mjs";
import { ensureAppUiDependencies } from "./install-bundled-extension-dependencies.mjs";

/**
 * Build one App UI with the App's own declared dependency tree.
 *
 * Every production and verification path uses this entry point so React,
 * MobX, and other singleton UI packages cannot accidentally resolve from Core.
 */
export async function buildAppUi(appRoot, { outDir, logLevel = "warn", emptyOutDir = true, onOutput } = {}) {
  const root = resolve(appRoot);
  const configFile = join(root, "ui", "vite.config.ts");
  if (!existsSync(configFile)) return false;
  const { owner, manifest } = ensureAppUiDependencies(root);
  const nodeEnv = process.env.NODE_ENV;
  try {
    await build({
      configFile,
      plugins: [appUiDependencies({ owner, manifest }), outDir && {
        name: "pinory-app-output",
        enforce: "post",
        config(config) {
          // Capture the declared asset root before redirecting this same build into staging.
          onOutput?.(resolve(config.root ?? process.cwd(), config.build?.outDir ?? "dist"));
          return { build: { outDir, emptyOutDir } };
        },
      }],
      logLevel,
    });
    return true;
  } finally {
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
  }
}
