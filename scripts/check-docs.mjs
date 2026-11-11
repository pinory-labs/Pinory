import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, extname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import MarkdownIt from "markdown-it";

// Public documentation is an interface: check links, examples and the published
// Host API inventory without starting an extension or contacting a provider.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const docs = resolve(root, "docs");
const markdown = new MarkdownIt();
const errors = [];
const documents = new Map();
const links = new Map();
function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (["node_modules", "dist", ".git"].includes(entry.name)) return [];
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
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
const files = walk(docs).filter(path => extname(path) === ".md");
for (const path of [resolve(root, "README.md"), ...files]) {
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
const reachable = new Set(), pending = [resolve(docs, "README.md")];
while (pending.length) {
  const path = pending.pop();
  if (reachable.has(path)) continue;
  reachable.add(path);
  pending.push(...(links.get(path) ?? []));
}
for (const path of files) if (!reachable.has(path)) errors.push(`${label(path)}: not reachable from docs/README.md`);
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
const described = new Set();
const backendGuide = readFileSync(resolve(docs, "extension-backends.md"), "utf8");
for (const match of backendGuide.matchAll(/^\| `([a-zA-Z.]+(?:\/[a-zA-Z]+)*)` \|/gm)) {
  const [first, ...rest] = match[1].split("/");
  const namespace = first.slice(0, first.lastIndexOf(".") + 1);
  described.add(first);
  for (const suffix of rest) described.add(namespace + suffix);
}
for (const method of published) if (!described.has(method)) errors.push(`Host API method missing from developer guide: ${method}`);
for (const method of described) if (!published.includes(method)) errors.push(`Developer guide lists an unknown Host API method: ${method}`);
function checkReferences(value) {
  if (!value || typeof value !== "object") return;
  if (typeof value.$ref === "string" && value.$ref.startsWith("#/")) {
    const target = value.$ref.slice(2).split("/").reduce((item, key) => item?.[key.replaceAll("~1", "/").replaceAll("~0", "~")], schema);
    if (target === undefined) errors.push(`OpenAPI reference is missing: ${value.$ref}`);
  }
  for (const item of Object.values(value)) checkReferences(item);
}
checkReferences(schema);
for (const file of walk(resolve(docs, "examples")).filter(path => ["app.json", "plugin.json", "package.json", "package-lock.json"].includes(path.split(/[\\/]/).at(-1)))) {
  try { JSON.parse(readFileSync(file, "utf8")); }
  catch (error) { errors.push(`${label(file)}: ${error.message}`); }
}
if (errors.length) {
  for (const error of errors) process.stderr.write(error + "\n");
  process.exitCode = 1;
} else {
  process.stdout.write(`Documentation OK: ${files.length + 1} Markdown files, ${linkCount} local links, ${jsonCount} JSON examples, ${methods.length} Host API methods.\n`);
}
