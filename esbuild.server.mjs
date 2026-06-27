import { rmSync } from "node:fs";
import { build } from "esbuild";

rmSync("build", { recursive: true, force: true });

await build({
  entryPoints: {
    "server/server": "app/server/server.ts",
    "server/channel-worker": "app/core/channel/worker.ts"
  },
  outdir: "build",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  packages: "external",
  sourcemap: false,
  logLevel: "info"
});
