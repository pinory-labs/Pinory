import { build } from "esbuild";
import { join } from "node:path";
await build({ entryPoints: [join(import.meta.dirname, "client.ts")], outfile: join(import.meta.dirname, "client.mjs"),
  bundle: true, platform: "browser", format: "esm", minify: true });
