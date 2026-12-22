import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { workspaceThemeJsonSchema } from "../resources/extension-runtime/workspace-theme.ts";
import { packageTheme } from "./theme-archive.mjs";
export { packageTheme };

if (process.argv[1] && resolve(process.argv[1])===import.meta.filename) {
  const [source,target]=process.argv.slice(2);
  if (source==="--examples") {
    const docs=resolve(import.meta.dirname,"../docs/public");
    for (const name of ["desktop","workbench","cards"]) {
      const dir=join(docs,"examples/workspace-themes",name);
      writeFileSync(dir+".zip",await packageTheme(dir));
    }
    writeFileSync(join(docs,"schemas/workspace-theme-v4.schema.json"),JSON.stringify(workspaceThemeJsonSchema(),null,2)+"\n");
    const { themeAuthorZip }=await import("./theme-author-kit.mjs");
    writeFileSync(join(docs,"examples/workspace-themes/author-kit.zip"),await themeAuthorZip());
  } else {
    if (!source || !target?.endsWith(".zip")) throw Error("Usage: node scripts/package-theme.mjs <folder> <new.zip> | --examples");
    writeFileSync(target,await packageTheme(resolve(source)),{flag:"wx"});
  }
}
