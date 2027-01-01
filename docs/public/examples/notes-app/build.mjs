import { build } from "esbuild";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = import.meta.dirname;
export const draftSdk = join(resolve(process.env.PINORY_SDK_ROOT ?? join(root, "../../../..")), "resources/extension-runtime/app-draft.ts");
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await build({ entryPoints: [join(root, "ui/client.mjs")], outfile: join(root, "ui/client.js"), bundle: true, format: "esm",
    platform: "browser", minify: true, alias: { "pinory-app-draft": draftSdk } });
