import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { build } from "esbuild";
import { checkExtensionBoundaries } from "./scripts/check-extension-boundaries.mjs";

await checkExtensionBoundaries();

await build({ entryPoints: ["app/builtin-apps/browser/rfb-input-filter.ts"], outfile: "resources/apps/pinory-browser/lib/rfb-input-filter.mjs", platform: "node", format: "esm", target: "node22", legalComments: "inline" });

rmSync("build", { recursive: true, force: true });

await build({
  entryPoints: {
    "server/server": "app/server/server.ts",
    "server/control-plane": "app/core/control-plane/index.ts",
    "tools/recover-owner": "scripts/recover-owner.ts",
    "server/channel-worker": "app/core/channel/worker.ts",
    "server/project-extension-worker": "app/core/extension-project-worker-entry.ts",
    "server/background-store": "app/core/extension-background-store-worker.ts",
    "server/native-filesystem-worker": "app/core/security/native-filesystem-worker.ts",
    "server/readiness-check": "scripts/wait-pinory-server.mjs",
    "pi-extensions/directory-guard/index": "app/core/pi-extensions/directory-guard/index.ts",
    "pi-extensions/mcp-bridge/index": "app/core/pi-extensions/mcp-bridge/index.ts",
    "pi-extensions/app-interaction/index": "app/core/pi-extensions/app-interaction/index.ts",
    "pi-extensions/resource-management/index": "app/core/pi-extensions/resource-management/index.ts",
    "pi-extensions/process-management/index": "app/core/pi-extensions/process-management/index.ts",
    "pi-extensions/collaboration/index": "app/core/pi-extensions/collaboration/index.ts",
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

// Keep role imports lazy in releases as well as source runs. One split graph
// shares request/security context across roles; independent bundles would not.
// Sibling chunks preserve the import.meta.url-relative runtime root and mounts.
await build({
  entryPoints: { "security-worker": "app/core/security/worker-entry.ts", "file-protocol-service": "app/core/system/file-protocol-service.ts" },
  outdir: "build/server",
  outExtension: { ".js": ".mjs" },
  chunkNames: "worker-[name]-[hash]",
  bundle: true,
  splitting: true,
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
