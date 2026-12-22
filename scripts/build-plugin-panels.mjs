import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { build } from "esbuild";
import { parse, serialize } from "parse5";
import { canonicalLocale, parseLocaleCatalog } from "../resources/extension-runtime/localization.mjs";

const sourceRoot = join(import.meta.dirname, "../resources/extensions");

async function panelCatalogs(directory) {
  const root = join(directory, "pinory-locales");
  const read = file => readFile(join(root, file), "utf8");
  const { sourceVersion, messages } = parseLocaleCatalog(await read("en.json"), { language: "en" });
  const catalogs = { en: { language: "en", sourceVersion, messages } };
  for (const file of (await readdir(root)).sort()) {
    if (file === "en.json") continue;
    const language = canonicalLocale(file.slice(0, -5));
    if (!language || file !== `${language}.json`) throw new Error(`Invalid panel catalog name: ${file}`);
    const raw = await read(file);
    if (!Object.hasOwn(JSON.parse(raw), "messages")) continue;
    const catalog = parseLocaleCatalog(raw, { language, sourceVersion, defaults: messages });
    catalogs[language] = { language, sourceVersion, messages: catalog.messages };
  }
  return catalogs;
}

// Settings panels are single HTML documents. Bundle only this package's messages,
// not the host catalog or the display metadata used by the extension list.
export async function buildPluginPanel(directory, destination = directory) {
  const catalogs = await panelCatalogs(directory);
  const document = parse(await readFile(join(directory, "panel/index.html"), "utf8"));
  let script;
  function visit(node) {
    for (const { name, value } of node.attrs ?? []) {
      if (name === "type" && value === "module" && node.tagName === "script") {
        if (script) throw new Error("Only one inline panel module is supported");
        script = node.childNodes[0];
      }
      if ((name === "data-text" || name.startsWith("data-text-")) && !Object.hasOwn(catalogs.en.messages, value))
        throw new Error(`Unknown panel message: ${value}`);
    }
    for (const child of node.childNodes ?? []) visit(child);
  }
  visit(document);
  if (!script?.value) throw new Error(`Missing module in ${directory}/panel/index.html`);
  const result = await build({
    stdin: { resolveDir: import.meta.dirname, contents: `
      import { bindPanelLocale } from "../resources/extension-runtime/panel-localization.mjs";
      const catalogs = ${JSON.stringify(catalogs)};
      ${script.value}` },
    write: false, bundle: true, minify: true, format: "esm", platform: "browser", target: "es2022",
    supported: { "inline-script": true }
  });
  script.value = result.outputFiles[0].text;
  const html = serialize(document);
  const output = join(destination, "panel/dist/index.html");
  const previous = await readFile(output, "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (previous === html) return;
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, html);
}

export async function buildPluginPanels(outputRoot = sourceRoot) {
  for (const entry of await readdir(sourceRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = join(sourceRoot, entry.name);
    const manifest = await readFile(join(directory, "plugin.json"), "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (manifest && JSON.parse(manifest).configPanel?.entry === "./panel/dist/index.html")
      await buildPluginPanel(directory, join(outputRoot, entry.name));
  }
}
