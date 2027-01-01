import { botWorkerBuild } from "./scripts/bot-worker-build.mjs";
import { buildAgentFilesystemWorker } from "./scripts/agent-filesystem-worker-build.mjs";
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { checkExtensionBoundaries } from "./scripts/check-extension-boundaries.mjs";

await checkExtensionBoundaries();

await build({ entryPoints: ["app/builtin-apps/browser/rfb-input-filter.ts"], outfile: "resources/apps/pinory-browser/lib/rfb-input-filter.mjs", platform: "node", format: "esm", target: "node22", legalComments: "inline" });

const buildDir = resolve(process.env.PINORY_BUILD_DIR ?? "build");
if (process.env.PINORY_BUILD_DIR) {
  if (existsSync(buildDir)) throw new Error("PINORY_BUILD_DIR must point to a new directory");
  mkdirSync(buildDir, { recursive: true });
} else rmSync(buildDir, { recursive: true, force: true });

// Keep the host's on-demand imports out of its initial module graph. Place
// shared chunks beside the entry so runtime paths still resolve from build/server.
await build({
  entryPoints: { server: "app/server/server.ts" },
  outdir: join(buildDir, "server"),
  chunkNames: "host-[name]-[hash]",
  bundle: true,
  splitting: true,
  platform: "node",
  target: "node22",
  format: "esm",
  packages: "external",
  logLevel: "info"
});

await build({
  entryPoints: {
    "server/control-plane": "app/core/control-plane/index.ts",
    "tools/recover-owner": "scripts/recover-owner.ts",
    "tools/account-status": "scripts/account-status.ts",
    "server/channel-worker": "app/core/channel/worker.ts",
    "server/project-extension-worker": "app/core/extension-project-worker-entry.ts",
    "server/background-store": "app/core/extension-background-store-worker.ts",
    "server/bot-maintenance-worker": "app/core/bots/maintenance-worker.ts",
    "server/native-filesystem-worker": "app/core/security/native-filesystem-worker.ts",
    "server/transcript-worker": "app/server/transcript-worker.ts",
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
  outdir: buildDir,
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
  outdir: join(buildDir, "server"),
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
await buildAgentFilesystemWorker(buildDir);

for (const arch of ["x64", "arm64"]) {
  const directory = join(buildDir, `security/windows-job/win32-${arch}`);
  mkdirSync(directory, { recursive: true });
  copyFileSync(`app/core/security/windows-job/win32-${arch}/supervisor.exe`, `${directory}/supervisor.exe`);
}

await build({
  entryPoints: ["app/core/bots/workspace-worker.ts"], outfile: join(buildDir, "bot/worker.mjs"),
  ...botWorkerBuild,
  bundle: true, platform: "node", target: "node22", format: "esm", packages: "external",
});
