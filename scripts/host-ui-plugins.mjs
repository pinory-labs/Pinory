import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { deepStrictEqual, ok } from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { builtinWorkspaceThemes } from "../app/shared/workspace-presentation.ts";
import { defaultInterfaceLanguage, interfaceLanguages } from "../app/ui/app/interface-catalogs.ts";
import { parseLocaleCatalog } from "../resources/extension-runtime/localization.mjs";
import { validateWorkspaceTheme } from "../resources/extension-runtime/workspace-theme.ts";

const builtinUiData = {
  name: "pinory-validate-builtin-ui-data",
  apply: "build",
  async buildStart() {
    for (const [preset, theme] of Object.entries(builtinWorkspaceThemes)) {
      ok(theme.wide && theme.narrow, `${preset} must provide both workspace variants`);
      deepStrictEqual(validateWorkspaceTheme(theme), theme, `${preset} must render as distributed`);
    }
    const catalogs = new Map(await Promise.all(Object.keys(interfaceLanguages).map(async language =>
      [language, await readFile(new URL(`../app/ui/app/locales/${language}.json`, import.meta.url), "utf8")])));
    const defaults = parseLocaleCatalog(catalogs.get(defaultInterfaceLanguage), { language: defaultInterfaceLanguage });
    for (const [language, source] of catalogs) {
      const catalog = parseLocaleCatalog(source, { language, sourceVersion: defaults.sourceVersion, defaults: defaults.messages });
      deepStrictEqual(Object.keys(catalog.messages).sort(), Object.keys(defaults.messages).sort(), `${language} must cover the source catalog`);
    }
  },
};

/** Production, preview and real-component fixtures must compile the same UI. */
export function hostUiPlugins() {
  return [react(), tailwindcss(), builtinUiData, {
    name: "pinory-react-singleton",
    config: () => ({ resolve: { dedupe: ["react", "react-dom"] } }),
  }];
}

export function hostUiBuildOptions(root) {
  return {
    rolldownOptions: { input: { workspace: resolve(root, "index.html"), recovery: resolve(root, "safe-mode.html") } },
  };
}

export const compressedWorkspaceAssets = {
  name: "pinory-compressed-workspace-assets",
  apply: "build",
  async writeBundle(options, bundle) {
    for (const name of Object.keys(bundle)) {
      if (!/^assets\/.+\.(?:js|css)$/.test(name)) continue;
      const path = resolve(options.dir ?? "dist", name);
      await writeFile(path + ".gz", gzipSync(await readFile(path)));
    }
  },
};
