import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { deepStrictEqual, ok } from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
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

const startupDocument = {
  name: "pinory-startup-document",
  transformIndexHtml: {
    order: "post",
    async handler(html, { path, bundle }) {
      const marker = "<style data-boot-style></style>";
      if (!html.includes(marker)) return html;
      const css = await readFile(new URL("../app/ui/boot-screen.css", import.meta.url), "utf8");
      html = html.replace(marker, `<style>${css}</style>`);
      const startupMarker = '<script data-startup-copy></script>';
      if (html.includes(startupMarker)) {
        const locales = new URL("../resources/locales/", import.meta.url);
        const keys = ["opening", "openingSafeMode", "workspaceOpeningProject", "checking", "checkingAgain",
          "authRedirect", "startupUnavailable", "retryStartup", "retry", "safeTitle", "returnToWorkspace"];
        const tags = (await readdir(locales, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name);
        const catalogs = Object.fromEntries(await Promise.all(tags.map(async tag => {
          const parts = await Promise.all(["common.json", "startup.json"].map(file => readFile(new URL(`${tag}/${file}`, locales), "utf8").then(JSON.parse)));
          const messages = Object.assign({}, ...parts);
          return [tag, Object.fromEntries(keys.filter(key => typeof messages[key] === "string").map(key => [key, messages[key]]))];
        })));
        const script = await readFile(new URL("../app/ui/startup-shell.js", import.meta.url), "utf8");
        html = html.replace(startupMarker, () => `<script>(${script.trim()})(${JSON.stringify(catalogs).replaceAll("<", "\\u003c")});</script>`);
      }
      if (!bundle || path !== "/index.html") return html;
      // Fetch the built stylesheet at normal priority without blocking the HTML
      // shell. The entry leaves the shell in place until the stylesheet loads.
      return html.replace(/<link rel="stylesheet" ([^>]+)>/g, (_, attributes) =>
        `<link rel="preload" as="style" ${attributes}>\n    <link rel="stylesheet" media="print" data-workspace-style ${attributes}>`);
    },
  },
};

/** Production, preview and real-component fixtures must compile the same UI. */
export function hostUiPlugins() {
  return [react(), tailwindcss(), builtinThemePlugin, builtinUiData, startupDocument, {
    name: "pinory-locale-bootstrap",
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
