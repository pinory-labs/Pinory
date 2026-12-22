import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import MarkdownIt from "markdown-it";
import { checkThemeSdk } from "./check-theme-sdk.mjs";

// Check links, examples and the public Host API inventory without starting
// an extension or contacting a provider. Maintainer material is opt-in.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const docs = resolve(root, "docs/public");
const development = resolve(root, "development");
const developmentOnly = [development, resolve(root, "reports")];
const privateDocs = ["commercial", "planning"].map(name => resolve(root, "docs", name));
function within(path, directory) {
  const child = relative(directory, path);
  return child !== ".." && !child.startsWith(".." + sep) && !isAbsolute(child);
}
const markdown = new MarkdownIt();
const errors = [];
const documents = new Map();
const links = new Map();
function walk(directory, exclude = []) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = resolve(directory, entry.name);
    if (["node_modules", "dist", ".git"].includes(entry.name) || exclude.includes(path)) return [];
    return entry.isDirectory() ? walk(path, exclude) : [path];
  });
}
function readDocument(path) {
  if (documents.has(path)) return documents.get(path);
  const tokens = markdown.parse(readFileSync(path, "utf8"), {});
  const anchors = new Set();
  const used = new Map();
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== "heading_open") continue;
    const label = (tokens[i + 1]?.children ?? []).map(token => token.content).join("");
    const slug = label.toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "").replace(/ /g, "-");
    const count = used.get(slug) ?? 0;
    anchors.add(count ? `${slug}-${count}` : slug);
    used.set(slug, count + 1);
  }
  const value = { tokens, anchors };
  documents.set(path, value);
  return value;
}
const label = path => relative(root, path).replaceAll("\\", "/");
let linkCount = 0, jsonCount = 0;
const markdownFiles = directory => existsSync(directory) ? walk(directory).filter(path => extname(path) === ".md") : [];
const publicFiles = walk(docs, privateDocs).filter(path => extname(path) === ".md");
const includeDevelopment = process.argv.includes("--development");
const developmentFiles = includeDevelopment ? markdownFiles(development) : [];
const includePrivate = process.argv.includes("--private");
const privateFiles = includePrivate ? privateDocs.flatMap(markdownFiles) : [];
const publicEntry = resolve(root, "README.md");
const chineseEntry = resolve(root, "README.zh-CN.md");
const isChinese = path => path.endsWith(".zh-CN.md");
const counterpart = path => isChinese(path) ? path.replace(/\.zh-CN\.md$/, ".md") : path.replace(/\.md$/, ".zh-CN.md");
const maintainerEntry = resolve(root, "AGENTS.md");
const files = [publicEntry, chineseEntry, ...publicFiles, ...(includeDevelopment ? [maintainerEntry, ...developmentFiles] : []), ...privateFiles];
for (const path of files) {
  const { tokens } = readDocument(path);
  for (const token of tokens) {
    if (token.type === "fence" && token.info.trim() === "json") {
      try { JSON.parse(token.content); jsonCount++; }
      catch (error) { errors.push(`${label(path)}:${(token.map?.[0] ?? 0) + 1}: invalid JSON example: ${error.message}`); }
    }
    for (const child of token.children ?? []) {
      const href = child.type === "link_open" ? child.attrGet("href") : child.type === "image" ? child.attrGet("src") : null;
      if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) continue;
      linkCount++;
      const [destination, fragment] = href.split("#", 2);
      const target = destination ? resolve(dirname(path), decodeURIComponent(destination.split("?", 1)[0])) : path;
      const location = `${label(path)}:${(token.map?.[0] ?? 0) + 1}`;
      const privateSource = privateDocs.some(directory => within(path, directory));
      if (!privateSource && privateDocs.some(directory => within(target, directory))) {
        errors.push(`${location}: documentation links to private commercial material ${href}`); continue;
      }
      if (!privateSource && (path === publicEntry || path === chineseEntry || within(path, docs)) && developmentOnly.some(directory => within(target, directory))) {
        errors.push(`${location}: public documentation links to maintainer material ${href}`); continue;
      }
      if (!existsSync(target)) errors.push(`${location}: missing link ${href}`);
      else if (extname(target) === ".md") {
        if (!links.has(path)) links.set(path, new Set());
        links.get(path).add(target);
        if (fragment && !readDocument(target).anchors.has(decodeURIComponent(fragment))) {
          errors.push(`${location}: missing heading ${href}`);
        }
      }
    }
  }
}
function checkNavigation(start, candidates, follow = () => true) {
  const reachable = new Set(), pending = [start];
  while (pending.length) {
    const path = pending.pop();
    if (reachable.has(path)) continue;
    reachable.add(path);
    pending.push(...[...(links.get(path) ?? [])].filter(follow));
  }
  for (const path of candidates) if (!reachable.has(path)) errors.push(`${label(path)}: not reachable from ${label(start)}`);
}
const released = new Set([publicEntry, chineseEntry, ...publicFiles]);
for (const path of released) {
  const other = counterpart(path);
  if (!released.has(other) || !links.get(path)?.has(other)) errors.push(`${label(path)}: missing corresponding language page or language switch`);
  for (const target of links.get(path) ?? []) {
    if (released.has(target) && isChinese(path) !== isChinese(target) && target !== other) {
      errors.push(`${label(path)}: ordinary link changes language: ${label(target)}`);
    }
  }
}
for (const entry of [publicEntry, chineseEntry]) {
  const sameLanguage = path => released.has(path) && isChinese(path) === isChinese(entry);
  checkNavigation(entry, [...released].filter(sameLanguage), sameLanguage);
}
// Maintainer research and private planning notes are a searchable archive, not
// a user-facing navigation tree. Validate their links, but require reachability
// only for the released handbook above.
const schema = JSON.parse(readFileSync(resolve(docs, "schemas/host-api-v1.openapi.json"), "utf8"));
const host = readFileSync(resolve(root, "app/core/security/extension-host-http.ts"), "utf8");
const sharedDispatch = readFileSync(resolve(root, "app/core/extension-host-dispatch.ts"), "utf8");
// HTTP routes ordinary JSON calls through the shared registry before handling
// transport-owned calls locally; validate both implementation sources.
const methods = [...new Set([
  ...[...host.matchAll(/case "([a-zA-Z.]+)":/g)].map(match => match[1]),
  ...[...sharedDispatch.matchAll(/^\s*"([a-zA-Z.]+)":/gm)].map(match => match[1]),
])];
const published = schema.paths["/v1/call/{method}"].post.parameters.find(parameter => parameter.name === "method").schema.enum;
for (const method of methods) if (!published.includes(method)) errors.push(`Host API method missing from OpenAPI: ${method}`);
for (const method of published) if (!methods.includes(method)) errors.push(`OpenAPI method has no Host API implementation: ${method}`);
for (const guide of ["extension-backends.md", "extension-backends.zh-CN.md"]) {
  const described = new Set();
  const backendGuide = readFileSync(resolve(docs, guide), "utf8");
  for (const match of backendGuide.matchAll(/^\| `([a-zA-Z.]+(?:\/[a-zA-Z]+)*)` \|/gm)) {
    const [first, ...rest] = match[1].split("/");
    const namespace = first.slice(0, first.lastIndexOf(".") + 1);
    described.add(first);
    for (const suffix of rest) described.add(namespace + suffix);
  }
  for (const method of published) if (!described.has(method)) errors.push(`${guide}: missing Host API method ${method}`);
  for (const method of described) if (!published.includes(method)) errors.push(`${guide}: unknown Host API method ${method}`);
}
function checkReferences(value) {
  if (!value || typeof value !== "object") return;
  if (typeof value.$ref === "string" && value.$ref.startsWith("#/")) {
    const target = value.$ref.slice(2).split("/").reduce((item, key) => item?.[key.replaceAll("~1", "/").replaceAll("~0", "~")], schema);
    if (target === undefined) errors.push(`OpenAPI reference is missing: ${value.$ref}`);
  }
  for (const item of Object.values(value)) checkReferences(item);
}
checkReferences(schema);
const themeMethods = await checkThemeSdk(root, docs, ["workspace-themes.md", "workspace-themes.zh-CN.md"]
  .map(path => [path, readDocument(resolve(docs, path)).tokens]), errors);
// Public App examples are also executable author references. Catch missing
// artwork here instead of letting an Agent discover it only at marketplace
// submission time.
for (const file of walk(resolve(docs, "examples")).filter(path => ["app.json", "plugin.json", "package.json", "package-lock.json"].includes(basename(path)))) {
  try {
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    if (basename(file) !== "app.json") continue;
    const packageRoot = dirname(file);
    for (const view of manifest.apps) {
      if (typeof view.iconAsset !== "string" || !view.iconAsset) {
        errors.push(`${label(file)}: App view ${view.id ?? "<unknown>"} must declare iconAsset`);
        continue;
      }
      const entry = resolve(packageRoot, view.entry);
      const icon = resolve(dirname(entry), view.iconAsset);
      if (!within(icon, packageRoot) || !statSync(icon, { throwIfNoEntry: false })?.isFile())
        errors.push(`${label(file)}: missing App icon ${view.iconAsset}`);
    }
  } catch (error) { errors.push(`${label(file)}: ${error.message}`); }
}
if (errors.length) {
  for (const error of errors) process.stderr.write(error + "\n");
  process.exitCode = 1;
} else {
  process.stdout.write(`Documentation OK: ${files.length} Markdown files, ${linkCount} local links, ${jsonCount} JSON examples, ${methods.length} Host API methods, ${themeMethods} Theme SDK methods.\n`);
}
