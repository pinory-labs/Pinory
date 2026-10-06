import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { resolve } from "node:path";
import { readWebAccessSettings } from "./app/core/web-settings.ts";
import { rejectDisallowedWebHost, rejectDisallowedWebUpgrade } from "./app/server/web-host-policy.ts";

const runtimeDataPath = normalizeWatchPath(resolve(process.env.PINORY_HOME ?? process.env.PIAGENTUI_HOME ?? "userdata"));
const webAccess = readWebAccessSettings(resolve(runtimeDataPath, ".pi/settings.json"));

function normalizeWatchPath(value: string): string {
  const normalized = resolve(value).replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isRuntimeDataPath(value: string): boolean {
  const normalized = normalizeWatchPath(value);
  return normalized === runtimeDataPath || normalized.startsWith(`${runtimeDataPath}/`);
}

export default defineConfig({
  plugins: [vue(), {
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
  define: {
    __VUE_OPTIONS_API__: true,
    __VUE_PROD_DEVTOOLS__: false,
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false
  },
  server: {
    host: process.env.PINORY_WEB_HOST ?? process.env.PIAGENTUI_WEB_HOST ?? "0.0.0.0",
    port: 30142,
    strictPort: true,
    // Shared Pinory middleware enforces the global rules, including IP and deny entries.
    allowedHosts: true,
    watch: {
      ignored: isRuntimeDataPath
    },
    proxy: {
      "/api": {
        target: "http://127.0.0.1:30143",
        ws: true,
        xfwd: true
      }
    }
  },
  preview: { allowedHosts: true, strictPort: true }
});
