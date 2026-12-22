import { build } from "esbuild";
import { prepareDisplayCatalog } from "../../../../app/core/extension-display-catalog.ts";
import { readFileSync } from "node:fs";
import { copyFile, cp, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = import.meta.dirname;
const output = process.argv[2] ? resolve(process.argv[2]) : join(root, "dist");
await mkdir(output, { recursive: true });
await Promise.all([
  build({ entryPoints:[join(root,"client.js")], outfile:join(output,"client.mjs"), bundle:true, platform:"browser", format:"esm", minify:true }),
  build({ entryPoints:[join(root,"http.js")], outfile:join(output,"http.mjs"), bundle:true, platform:"node", format:"esm" }),
  ...["index.html","app.json","icon.svg"].map(name => copyFile(join(root,name),join(output,name))),
  cp(join(root, "pinory-locales"), join(output, "pinory-locales"), { recursive: true }),
]);
prepareDisplayCatalog(output, JSON.parse(readFileSync(join(output, "app.json"), "utf8")));
