import { build } from "esbuild";
import { join } from "node:path";
await build({ entryPoints: [join(import.meta.dirname, "ui/client.mjs")], outfile: join(import.meta.dirname, "ui/client.js"), bundle: true, format: "esm", platform: "browser", minify: true });
