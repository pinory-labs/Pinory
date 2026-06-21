import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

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
    proxy: {
      "/api": {
        target: "http://127.0.0.1:30143",
        xfwd: true
      }
    }
  }
});
