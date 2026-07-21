import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { resolve } from "node:path";

const runtimeDataPath = normalizeWatchPath(resolve(process.env.PIAGENTUI_HOME ?? "userdata"));

function normalizeWatchPath(value: string): string {
  const normalized = resolve(value).replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isRuntimeDataPath(value: string): boolean {
  const normalized = normalizeWatchPath(value);
  return normalized === runtimeDataPath || normalized.startsWith(`${runtimeDataPath}/`);
}

export default defineConfig({
  plugins: [vue()],
  define: {
    __VUE_OPTIONS_API__: true,
    __VUE_PROD_DEVTOOLS__: false,
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false
  },
  server: {
    host: process.env.PIAGENTUI_WEB_HOST ?? "0.0.0.0",
    port: 30142,
    watch: {
      ignored: isRuntimeDataPath
    },
    proxy: {
      "/api": {
        target: "http://127.0.0.1:30143",
        xfwd: true
      }
    }
  }
});
