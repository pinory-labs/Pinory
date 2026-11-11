import { resolve } from "node:path";
import { defineConfig } from "vite";
import { hostUiPlugins } from "../../../scripts/host-ui-plugins.mjs";

export default defineConfig({
  root: resolve(import.meta.dirname),
  plugins: hostUiPlugins(),
  server: { host: "127.0.0.1", port: 4179, strictPort: true },
  build: { rollupOptions: { input: resolve(import.meta.dirname, "preview.html") } },
  appType: "spa",
});
