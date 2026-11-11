import { defineConfig } from "vite";
import { hostUiPlugins } from "./scripts/host-ui-plugins.mjs";
import { resolve } from "node:path";
import { readWebAccessSettings } from "./app/core/web-settings.ts";
import { rejectDisallowedWebHost, rejectDisallowedWebUpgrade } from "./app/server/web-host-policy.ts";
import { buildAppUis } from "./scripts/build-apps.mjs";
import { decorateAppLaunchHtml } from "./app/core/apps/launch.ts";
import { closeControlPlane } from "./app/core/control-plane/index.ts";

const runtimeDataPath = normalizeWatchPath(resolve(process.env.PINORY_HOME ?? "userdata"));
const webAccess = readWebAccessSettings(resolve(runtimeDataPath, ".pi/settings.json"));

function normalizeWatchPath(value: string): string {
  const normalized = resolve(value).replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isRuntimeDataPath(value: string): boolean {
  const normalized = normalizeWatchPath(value);
  return normalized === runtimeDataPath || normalized.startsWith(`${runtimeDataPath}/`);
}

const appUiOutput = normalizeWatchPath(resolve("resources/apps"));
function ignoredDevelopmentPath(value: string): boolean {
  const path = normalizeWatchPath(value);
  return isRuntimeDataPath(path) || path.startsWith(appUiOutput + "/") && /\/ui\/dist(?:\/|$)/.test(path);
}

export default defineConfig({
  plugins: [...hostUiPlugins(), {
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
  }, {
    name: "pinory-app-ui-development",
    apply: "serve",
    async configureServer(server) {
      await buildAppUis();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let building = Promise.resolve();
      const appsRoot = normalizeWatchPath(resolve("resources/apps"));
      const sdkRoot = normalizeWatchPath(resolve("resources/extension-runtime"));
      server.watcher.add([resolve("resources/apps"), resolve("resources/extension-runtime")]);
      server.watcher.on("change", path => {
        const file = normalizeWatchPath(path);
        if ((file.startsWith(appsRoot + "/") && file.includes("/ui/") && !file.includes("/dist/")) || file.startsWith(sdkRoot + "/")) {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            building = building.then(buildAppUis).then(() => { server.ws.send({ type: "full-reload" }); })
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
      server.httpServer?.prependListener("upgrade", (request, socket) => rejectDisallowedWebUpgrade(request, socket, webAccess));
    },
    configurePreviewServer(server) {
      server.middlewares.use((request, response, next) => {
        if (!rejectDisallowedWebHost(request, response, webAccess)) next();
      });
    }
  }],
  server: {
    // The API owns CORS for opaque App frames, including OPTIONS preflights.
    cors: false,
    host: process.env.PINORY_WEB_HOST ?? "0.0.0.0",
    port: 30142,
    strictPort: true,
    // Shared Pinory middleware enforces the global rules, including IP and deny entries.
    allowedHosts: true,
    watch: {
      // App builds are served by the backend. Their output must not trigger
      // HMR during configureServer, before the host plugin graph is ready.
      ignored: ignoredDevelopmentPath
    },
    proxy: {
      "^/launch/[a-f0-9]{32}/(?:manifest\\.webmanifest|icon(?:\\.png)?)(?:\\?|$)": { target: "http://127.0.0.1:30143" },
      "/api": {
        target: "http://127.0.0.1:30143",
        ws: true,
        xfwd: true
      }
    }
  },
  preview: { allowedHosts: true, strictPort: true }
});
