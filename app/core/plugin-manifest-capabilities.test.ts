import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { readPluginManifest, readPluginSkillPaths } from "./plugin-manifest.ts";

test("normalizes Pinory contracts, tool metadata, and activation without loading runtime code", () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-openclaw-manifest-"));
  try {
    writeFileSync(join(root, "plugin.json"), JSON.stringify({
      id: "sample",
      contracts: { tools: ["lookup", "search"] },
      toolMetadata: { lookup: { optional: true, aliases: ["find"] } },
      activation: { onStartup: false, onCommands: ["sample"], onCapabilities: ["tool"] },
      capabilitySets: [{ id: "research", skills: ["sample"], mcpServers: ["main"], tools: ["lookup"] }],
      configSchema: { type: "object" }
    }), "utf8");

    const manifest = readPluginManifest(root);
    assert.deepEqual(manifest.contracts, { tools: ["lookup", "search"] });
    assert.deepEqual(manifest.toolMetadata.lookup, { optional: true, aliases: ["find"], authProviders: [] });
    assert.equal(manifest.activation?.onStartup, false);
    assert.deepEqual(manifest.activation?.onCommands, ["sample"]);
    assert.deepEqual(manifest.capabilitySets[0], {
      id: "research",
      label: undefined,
      description: undefined,
      skills: ["sample"],
      mcpServers: ["main"],
      tools: ["lookup"]
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("OpenClaw packages require explicit import migration before runtime discovery", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-legacy-manifest-"));
  try {
    writeFileSync(join(root, "openclaw.plugin.json"), JSON.stringify({ id: "legacy", skills: ["./skills"] }));
    writeFileSync(join(root, "package.json"), JSON.stringify({ openclaw: { extensions: ["./runtime.mjs"] } }));
    const manifest = readPluginManifest(root);
    assert.equal(manifest.format, "none");
    assert.deepEqual(manifest.runtimeEntries, []);
    assert.deepEqual(manifest.skills, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("rejects manifest Skill paths outside the plugin root", () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-plugin-skill-boundary-"));
  const plugin = join(root, "plugin");
  const outside = join(root, "outside", "SKILL.md");
  try {
    mkdirSync(plugin, { recursive: true });
    mkdirSync(join(root, "outside"), { recursive: true });
    writeFileSync(outside, "---\nname: outside\ndescription: outside\n---\n", "utf8");
    writeFileSync(join(plugin, "plugin.json"), JSON.stringify({
      id: "sample",
      skills: ["../outside/SKILL.md"]
    }), "utf8");
    assert.deepEqual(readPluginSkillPaths(plugin), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bundled direct-tool plugins publish static tool contracts", () => {
  const expected = new Map<string, string[]>([
    ["pi-knowledge", ["knowledge_search"]],
    ["pi-tasks", ["pi_tasks"]],
    ["mempalace", [
      "mempalace_remember",
      "mempalace_search",
      "mempalace_list",
      "mempalace_delete",
      "mempalace_maintain"
    ]]
  ]);

  for (const [pluginId, tools] of expected) {
    const manifest = readPluginManifest(resolve("resources", "extensions", pluginId));
    assert.equal(manifest.id, pluginId);
    assert.deepEqual(manifest.contracts?.tools, tools);
  }
});
