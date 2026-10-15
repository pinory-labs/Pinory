import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { build } from "esbuild";
import { checkExtensionBoundaries } from "./scripts/check-extension-boundaries.mjs";

await checkExtensionBoundaries();

await build({ entryPoints: ["app/core/browser/rfb-input-filter.ts"], outfile: "resources/extensions/pinory-browser/lib/rfb-input-filter.mjs", platform: "node", format: "esm", target: "node22", legalComments: "inline" });

rmSync("build", { recursive: true, force: true });

await build({
  entryPoints: {
    "server/server": "app/server/server.ts",
    "server/channel-worker": "app/core/channel/worker.ts",
    "server/security-worker": "app/core/security/worker-entry.ts",
    "server/readiness-check": "scripts/wait-pinory-server.mjs",
    "pi-extensions/context-errors/index": "app/core/pi-extensions/context-errors/index.ts",
    "pi-extensions/directory-guard/index": "app/core/pi-extensions/directory-guard/index.ts",
    "pi-extensions/mcp-bridge/index": "app/core/pi-extensions/mcp-bridge/index.ts",
    "pi-extensions/app-interaction/index": "app/core/pi-extensions/app-interaction/index.ts",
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

for (const arch of ["x64", "arm64"]) {
  const directory = `build/security/windows-job/win32-${arch}`;
  mkdirSync(directory, { recursive: true });
  copyFileSync(`app/core/security/windows-job/win32-${arch}/supervisor.exe`, `${directory}/supervisor.exe`);
}
