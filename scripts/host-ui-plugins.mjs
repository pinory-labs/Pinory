import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { deepStrictEqual, ok } from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { builtinWorkspaceThemes } from "../app/shared/workspace-presentation.ts";
import { validateWorkspaceTheme } from "../resources/extension-runtime/workspace-theme.ts";
import { indexUiLocales } from "./index-ui-locales.mjs";
import { builtinThemePlugin } from "./build-themes.mjs";

const builtinUiData = {
  name: "pinory-validate-builtin-ui-data",
  apply: "build",
  async buildStart() {
    await indexUiLocales();
    for (const [preset, theme] of Object.entries(builtinWorkspaceThemes)) {
      ok(theme.wide && theme.narrow, `${preset} must provide both workspace variants`);
      deepStrictEqual(validateWorkspaceTheme(theme), theme, `${preset} must render as distributed`);
    }
  },
};

/** Production, preview and real-component fixtures must compile the same UI. */
export function hostUiPlugins() {
  return [react(), tailwindcss(), builtinThemePlugin, builtinUiData, {
    name: "pinory-locale-bootstrap",
    async transformIndexHtml() {
      return [{ tag: "script", children: await readFile(new URL("../app/ui/boot-language.js", import.meta.url), "utf8"), injectTo: "head" }];
    },
    configureServer(server) {
      if (server.config.server.proxy?.["/api"]) return;
      server.middlewares.use("/api/interface-locales", async (_request, response, next) => {
        try {
          const { initialCatalogs } = await import("../app/core/interface-source.ts");
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify(initialCatalogs));
        } catch (error) { next(error); }
      });
    },
  }, {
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
