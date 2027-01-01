import { join } from "node:path";
import { build } from "esbuild";

export function buildAgentFilesystemWorker(outdir) {
  // The file tool protocol is shipped by Core, not by the Runner image.
  // Keep Pi's text tools out of the worker's initial module graph.
  return build({
    entryPoints: { "agent-filesystem-worker": "resources/extension-runtime/agent-filesystem-worker.mjs" },
    outdir: join(outdir, "server"),
    outExtension: { ".js": ".mjs" },
    chunkNames: "worker-agent-[name]-[hash]",
    bundle: true,
    splitting: true,
    platform: "node",
    target: "node22",
    format: "esm",
    banner: { js: 'import { createRequire as workerRequire } from "node:module"; const require = workerRequire(import.meta.url);' },
    metafile: true,
  });
}
