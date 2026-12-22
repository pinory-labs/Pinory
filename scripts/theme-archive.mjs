import { readFileSync, readdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { parseWorkspaceTheme, workspaceThemeAssetPaths } from "../resources/extension-runtime/workspace-theme.ts";
import { ThemeLocaleFiles } from "../resources/extension-runtime/workspace-theme-text.ts";
import { readWorkspaceThemeArchive } from "../resources/extension-runtime/workspace-theme-archive.ts";
import { writeWorkspaceThemeZip } from "../app/core/platform/workspace-theme-zip.ts";

export async function packageTheme(root) {
  const read = path => {
    let file=root;
    for (const name of path.split("/")) {
      file=join(file,name);
      if (lstatSync(file).isSymbolicLink()) throw Error("Invalid theme path: "+path);
    }
    const bytes = readFileSync(file);
    return path.endsWith(".png") ? bytes : Buffer.from(new TextDecoder("utf8", { fatal:true }).decode(bytes).replaceAll("\r\n","\n"));
  };
  const locales=new ThemeLocaleFiles();
  if (lstatSync(join(root,"locales"),{throwIfNoEntry:false})?.isDirectory()) {
    for (const file of readdirSync(join(root,"locales")).sort()) locales.add(`locales/${file}`,read(`locales/${file}`));
  }
  const theme=parseWorkspaceTheme(new TextDecoder("utf8",{fatal:true}).decode(read("theme.json")),locales);
  const assets=new Map(workspaceThemeAssetPaths(theme).map(path=>[path,read(path)]));
  const bytes=await buffer(writeWorkspaceThemeZip({theme,assets}).stream);
  await readWorkspaceThemeArchive(bytes);
  return bytes;
}
