import { rmSync } from "node:fs";
import { build } from "esbuild";

rmSync("build", { recursive: true, force: true });

await build({
  entryPoints: {
    "server/server": "app/server/server.ts",
    "server/channel-worker": "app/core/channel/worker.ts",
    "pi-extensions/context-errors/index": "app/core/pi-extensions/context-errors/index.ts",
    "pi-extensions/directory-guard/index": "app/core/pi-extensions/directory-guard/index.ts",
    "pi-extensions/mcp-bridge/index": "app/core/pi-extensions/mcp-bridge/index.ts",
    "pi-extensions/media-references/index": "app/core/pi-extensions/media-references/index.ts",
    "pi-extensions/model-capabilities/index": "app/core/pi-extensions/model-capabilities/index.ts",
    "pi-extensions/turn-plan/index": "app/core/pi-extensions/turn-plan/index.ts"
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
