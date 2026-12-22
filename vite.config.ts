import { defineConfig } from "vite";
import { compressedWorkspaceAssets, hostUiBuildOptions, hostUiPlugins } from "./scripts/host-ui-plugins.mjs";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { readWebAccessSettings } from "./app/core/web-settings.ts";
import { rejectDisallowedWebHost, rejectDisallowedWebUpgrade } from "./app/server/web-host-policy.ts";
import { buildAppUis, isAppUiSource } from "./scripts/build-apps.mjs";
import { buildPluginPanels } from "./scripts/build-plugin-panels.mjs";
import { coreProfile } from "./app/shared/core-profile.ts";
import { decorateAppLaunchHtml } from "./app/core/apps/launch.ts";
import { closeControlPlane } from "./app/core/control-plane/index.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isRecoveryEntry, recoveryDocument } from "./app/server/workspace-recovery-navigation.ts";

const serveRecovery = (readHtml: () => Promise<string>) =>
  async (request: IncomingMessage, response: ServerResponse, next: (error?: unknown) => void) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (!isRecoveryEntry(url.pathname) || !["GET","HEAD"].includes(request.method ?? "")) return next();
    try {
      const html = recoveryDocument(await readHtml(), request, response, url);
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(request.method === "HEAD" ? undefined : html);
    } catch (error) { next(error); }
  };

const runtimeDataPath = normalizeWatchPath(resolve(process.env.PINORY_HOME ?? "userdata"));
const webAccess = readWebAccessSettings(resolve(runtimeDataPath, ".pi/settings.json"));
const backend = `http://127.0.0.1:${process.env.PINORY_PORT ?? "30143"}`;
const distOutput = process.env.PINORY_DIST_DIR ? resolve(process.env.PINORY_DIST_DIR) : "dist";
if (process.env.PINORY_DIST_DIR && existsSync(distOutput))
  throw new Error("PINORY_DIST_DIR must point to a new directory");

function normalizeWatchPath(value: string): string {
  const normalized = resolve(value).replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isRuntimeDataPath(value: string): boolean {
  const normalized = normalizeWatchPath(value);
  return normalized === runtimeDataPath || normalized.startsWith(`${runtimeDataPath}/`);
}

const appUiOutput = normalizeWatchPath(resolve("resources/apps"));
const pluginRoot = normalizeWatchPath(resolve("resources/extensions"));
const managedRuntime = normalizeWatchPath(resolve(process.env.PINORY_RUNTIME_DIR ?? "runtime"));
function ignoredDevelopmentPath(value: string): boolean {
  const path = normalizeWatchPath(value);
  return isRuntimeDataPath(path) || path === managedRuntime || path.startsWith(managedRuntime + "/")
    || path.startsWith(pluginRoot + "/") && /\/panel\/dist(?:\/|$)/.test(path)
    || path.startsWith(appUiOutput + "/") && /\/ui\/dist(?:\/|$)/.test(path);
}

export default defineConfig({
  // Other HTML files belong to installed Apps, tests or previous builds.
  // Only the two host documents are Vite dependency discovery entrypoints.
  optimizeDeps: { entries: ["index.html", "safe-mode.html"] },
  build: { ...hostUiBuildOptions(resolve(".")), outDir: distOutput },
  plugins: [...hostUiPlugins(), compressedWorkspaceAssets, {
    name: "pinory-app-launch-metadata",
    transformIndexHtml(html, context) { return decorateAppLaunchHtml(html, new URL(context.originalUrl ?? context.path, "http://localhost")); },
    configureServer(server) {
      // Launch metadata lazily opens Vite's own control database. Release its
      // SQLite handles with the dev server, including programmatic test servers.
      server.httpServer?.once("close", closeControlPlane);
    },
  }, {
    name: "pinory-app-ui-builds",
    apply: "build",
    buildStart: buildAppUis,
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "pinory-compatibility.json", source: JSON.stringify(coreProfile, null, 2) });
    },
  }, {
    name: "pinory-app-ui-development",
    apply: "serve",
    async configureServer(server) {
      await Promise.all([buildAppUis(), buildPluginPanels()]);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let building = Promise.resolve();
      const appsRoot = normalizeWatchPath(resolve("resources/apps"));
      const sdkRoot = normalizeWatchPath(resolve("resources/extension-runtime"));
      server.watcher.add([resolve("resources/apps"), resolve("resources/extension-runtime"), resolve("resources/extensions")]);
      let panelsDirty = false, appsDirty = false;
      server.watcher.on("all", (event, path) => {
        if (!["change", "add", "unlink"].includes(event)) return;
        const file = normalizeWatchPath(path);
        const shared = file.startsWith(sdkRoot + "/");
        const panel = file.startsWith(pluginRoot + "/") && /\/(?:panel\/index\.html|pinory-locales\/[^/]+\.json|plugin\.json)$/.test(file);
        const app = file.startsWith(appsRoot + "/") && isAppUiSource(file.slice(appsRoot.length + 1));
        if (shared || panel || app) {
          panelsDirty ||= shared || panel;
          appsDirty ||= shared || app;
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            const panels = panelsDirty, apps = appsDirty;
            panelsDirty = appsDirty = false;
            building = building.then(async () => {
              if (panels) await buildPluginPanels();
              if (apps) await buildAppUis();
            }).then(() => { server.ws.send({ type: "full-reload" }); })
              .catch(error => { server.config.logger.error(String(error)); });
          }, 100);
        }
      });
      server.httpServer?.on("close", () => { if (timer) clearTimeout(timer); });
    },
  }, {
    name: "pinory-web-host-policy",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (!rejectDisallowedWebHost(request, response, webAccess)) next();
      });
      server.middlewares.use(serveRecovery(async () => server.transformIndexHtml("/safe-mode.html",
        await readFile(resolve(server.config.root, "safe-mode.html"), "utf8"))));
      server.httpServer?.prependListener("upgrade", (request, socket) => rejectDisallowedWebUpgrade(request, socket, webAccess));
    },
    configurePreviewServer(server) {
      server.middlewares.use((request, response, next) => {
        if (!rejectDisallowedWebHost(request, response, webAccess)) next();
      });
      server.middlewares.use(serveRecovery(() => readFile(resolve(server.config.root, server.config.build.outDir, "safe-mode.html"), "utf8")));
    }
  }],
  server: {
    // The API owns CORS for opaque App frames, including OPTIONS preflights.
    cors: false,
    host: process.env.PINORY_WEB_HOST ?? "0.0.0.0",
    port: 30142,
    strictPort: true,
    fs: {
      // Vite replaces its default deny list when one is supplied.
      deny: [".env", ".env.*", "*.{crt,pem,key,p12,pfx,cer,der}", ".npmrc", ".yarnrc.yml", "**/.git/**",
        "**/docs/commercial/**", "**/docs/planning/**"],
    },
    // Shared Pinory middleware enforces the global rules, including IP and deny entries.
    allowedHosts: true,
    watch: {
      // App builds are served by the backend. Their output must not trigger
      // HMR during configureServer, before the host plugin graph is ready.
      ignored: ignoredDevelopmentPath
    },
    proxy: {
      "^/launch/[a-f0-9]{32}/(?:manifest\\.webmanifest|icon(?:\\.png)?)(?:\\?|$)": { target: backend },
      // These are full-page login navigations, not SPA routes.
      "^/platform/(?:login|callback)(?:\\?|$)": { target: backend },
      "/api": {
        target: backend,
        ws: true,
        xfwd: true
      }
    }
  },
  preview: { allowedHosts: true, strictPort: true }
});
