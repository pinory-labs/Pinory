import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { loadSkillsFromDir } from "@earendil-works/pi-coding-agent";
import { openControlPlane } from "../app/core/control-plane/index.ts";
import { resolveRuntimeLayout } from "../resources/extension-runtime/runtime-environment.mjs";

const root = resolve(import.meta.dirname, "..");
const { home, agent } = resolveRuntimeLayout(root);
const scopes = [join(root, "resources", "skills"), join(agent, "skills")];
const plugins = [], apps = [];
function addExtensionsAt(base) {
  addExtensions(join(base, "extensions"), "plugin");
  addExtensions(join(base, "apps"), "app");
}
addExtensionsAt(join(root, "resources"));
addExtensionsAt(agent);
const databaseFile = join(home, ".pi/pinory/control.sqlite");
const projects = new Set();
if (existsSync(databaseFile)) {
  const plane = openControlPlane(databaseFile);
  try { for (const project of plane.projects.list()) projects.add(project.path); }
  finally { plane.database.close(); }
}
for (const project of projects) {
  const pi = join(project, ".pi");
  if (existsSync(join(pi, "skills"))) scopes.push(join(pi, "skills"));
  addExtensionsAt(pi);
}
function addExtensions(base, kind) {
  if (!existsSync(base)) return;
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const path = join(base, entry.name);
    const file = join(path, kind === "app" ? "app.json" : "plugin.json");
    if (!existsSync(file)) continue;
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    (kind === "app" ? apps : plugins).push({ id: manifest.id, path: relative(root, path), format: kind, skills: manifest.skills ?? [] });
    for (const skill of manifest.skills ?? []) {
      const target = resolve(path, skill);
      if (target.startsWith(path + "/") || target.startsWith(path + "\\") || target === path) scopes.push(target);
    }
  }
}
const skills = [], diagnostics = [];
for (const dir of new Set(scopes)) {
  if (!existsSync(dir)) continue;
  const loaded = loadSkillsFromDir({ dir: statSync(dir).isFile() ? dirname(dir) : dir, source: "managed-audit" });
  diagnostics.push(...loaded.diagnostics);
  for (const skill of loaded.skills) {
    const body = readFileSync(skill.filePath, "utf8");
    const links = [...body.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)].map(match => match[1]);
    const missingReferences = links.filter(path => !/^(?:[a-z]+:|#|\/)/i.test(path)).filter(path => !existsSync(resolve(dirname(skill.filePath), path.split("#")[0])));
    skills.push({ name: skill.name, path: relative(root, skill.filePath), bytes: Buffer.byteLength(body),
      lines: body.split("\n").length, manualOnly: skill.disableModelInvocation, missingReferences,
      backup: /backup/i.test(skill.filePath),
      dependencyHints: [...new Set((body.match(/\b(?:node|npm|npx|pnpm|python|python3|pip|uv|ffmpeg|curl|browser_\w+|desk_\w+)\b/g) ?? []))],
      openclawReferences: /openclaw/i.test(body) });
  }
}
const report = { piVersion: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).dependencies["@earendil-works/pi-coding-agent"], generatedAt: new Date().toISOString(), plugins, apps, skills, diagnostics };
const output = process.argv[2];
if (output) writeFileSync(resolve(output), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
