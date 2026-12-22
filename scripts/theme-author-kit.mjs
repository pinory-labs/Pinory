import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buffer } from "node:stream/consumers";
import { ZipFile } from "yazl";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const source = path => readFileSync(resolve(root, path), "utf8").replaceAll("\r\n", "\n");

// Ship the same optional UI sources the built-ins use, not a second SDK implementation.
export async function themeAuthorFiles() {
  const { devDependencies, dependencies: host } = JSON.parse(source("package.json"));
  const packer = await build({
    absWorkingDir: root, entryPoints: ["scripts/theme-archive.mjs"], platform: "node", target: "node22",
    format: "esm", packages: "external", bundle: true, write: false, metafile: true,
  });
  const ui = "sdk/theme/@pinory/theme-ui";
  const pkg = JSON.parse(source(`${ui}/package.json`));
  const dependencies = Object.fromEntries(["esbuild", ...Object.keys(pkg.peerDependencies)].map(name => {
    if (!devDependencies[name]) throw Error(`Missing theme build dependency: ${name}`);
    return [name, devDependencies[name]];
  }));
  for (const { path } of Object.values(packer.metafile.outputs)[0].imports) {
    if (path.startsWith("node:")) continue;
    if (!host[path]) throw Error(`Missing theme packager dependency: ${path}`);
    dependencies[path] = host[path];
  }
  const manifest = {
    name: "pinory-theme-starter", private: true, type: "module", engines: { node: ">=22.18" }, scripts: { build: "node build.mjs" },
    devDependencies: { ...dependencies, [pkg.name]: `file:./${ui}` },
  };
  const files = new Map([["package.json", JSON.stringify(manifest, null, 2) + "\n"]]);
  files.set("theme-archive.mjs", packer.outputFiles[0].text);
  for (const path of ["LICENSE", "sdk/theme/theme-sdk-v1.d.ts", `${ui}/package.json`,
    ...pkg.files.map(file => `${ui}/${file}`)]) files.set(path, source(path));
  for (const path of ["build.mjs", "src/main.jsx", "src/style.css", "theme/theme.json", "theme/index.html",
    "theme/locales/en.json", "theme/locales/zh-CN.json"]) files.set(path, source(`sdk/theme/starter/${path}`));
  files.set("workspace-theme-v4.schema.json", source("docs/public/schemas/workspace-theme-v4.schema.json"));
  return files;
}

export async function themeAuthorZip() {
  const zip = new ZipFile();
  for (const [name, text] of await themeAuthorFiles())
    zip.addBuffer(Buffer.from(text), name, { mtime: new Date(2000, 0, 1), forceDosTimestamp:true, mode: 0o100644 });
  zip.end();
  return buffer(zip.outputStream);
}
