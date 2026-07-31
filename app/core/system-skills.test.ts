import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

const extensionsDir = resolve("resources", "extensions");
const maxSystemSkillEntryBytes = 5 * 1024;

test("declared system Skill entries stay compact and link valid references", () => {
  const skillFiles = declaredSystemSkillFiles();
  assert.ok(skillFiles.length > 0);

  for (const skillFile of skillFiles) {
    const source = readFileSync(skillFile, "utf8");
    assert.ok(
      Buffer.byteLength(source, "utf8") <= maxSystemSkillEntryBytes,
      `${skillFile} exceeds the ${maxSystemSkillEntryBytes}-byte progressive-disclosure limit`
    );

    for (const match of source.matchAll(/\]\((references\/[^)#?]+)(?:#[^)]+)?\)/g)) {
      const referencePath = resolve(dirname(skillFile), match[1]!);
      assert.equal(existsSync(referencePath), true, `${skillFile} links missing reference ${match[1]}`);
      assert.equal(statSync(referencePath).isFile(), true, `${match[1]} must be a file`);
    }
  }
});

function declaredSystemSkillFiles(): string[] {
  const files = new Set<string>();
  for (const entry of readdirSync(extensionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pluginDir = join(extensionsDir, entry.name);
    const manifestPath = join(pluginDir, "plugin.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { skills?: unknown };
    if (!Array.isArray(manifest.skills)) continue;

    for (const declared of manifest.skills) {
      if (typeof declared !== "string") continue;
      const skillPath = resolve(pluginDir, declared);
      assert.ok(skillPath === pluginDir || skillPath.startsWith(`${pluginDir}\\`) || skillPath.startsWith(`${pluginDir}/`));
      collectSkillFiles(skillPath, files);
    }
  }
  return [...files].sort();
}

function collectSkillFiles(path: string, files: Set<string>): void {
  if (!existsSync(path)) return;
  const stats = statSync(path);
  if (stats.isFile()) {
    if (path.toLowerCase().endsWith("skill.md")) files.add(path);
    return;
  }
  if (!stats.isDirectory()) return;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) collectSkillFiles(child, files);
    else if (entry.isFile() && entry.name.toLowerCase() === "skill.md") files.add(child);
  }
}
