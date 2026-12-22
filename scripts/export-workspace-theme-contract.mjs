import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { preProcessFile } from "typescript";

export async function exportWorkspaceThemeContract(marketRoot, { check = true } = {}) {
  const files = new Set(["package-contract.ts", "linux-release.ts", "ui-theme.ts", "workspace-theme.ts",
    "workspace-theme-archive.ts", "workspace-theme-text.ts"]);
  for (const name of files) {
    const source = new URL(`../resources/extension-runtime/${name}`, import.meta.url);
    const destination = resolve(marketRoot, "src/contracts", name);
    const contents = await readFile(source, "utf8");
    for (const {fileName} of preProcessFile(contents).importedFiles) {
      if (/^\.\/[\w-]+\.(ts|mjs)$/.test(fileName)) {
        files.add(fileName.slice(2));
        if (fileName.endsWith(".mjs")) files.add(fileName.slice(2, -4) + ".d.mts");
      }
    }
    const expected = contents.replace(/(\.\/[\w-]+)\.ts(['"])/g, "$1.js$2").replaceAll("\r\n", "\n");
    const actual = await readFile(destination, "utf8").then(content => content.replaceAll("\r\n", "\n"), error => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (actual === expected) continue;
    if (check) throw new Error(`Pinory Store contract differs: ${name}`);
    await writeFile(destination, expected);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [marketRoot, mode] = process.argv.slice(2);
  if (!marketRoot || (mode && mode !== "--check")) {
    console.error("Usage: node scripts/export-workspace-theme-contract.mjs <pinory-store> [--check]");
    process.exit(2);
  }
  await exportWorkspaceThemeContract(marketRoot, { check: mode === "--check" });
  console.log("Pinory and Pinory Store theme contracts match");
}
