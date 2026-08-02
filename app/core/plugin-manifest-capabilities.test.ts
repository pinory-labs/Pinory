import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readPluginManifest, readPluginSkillPaths } from "./plugin-manifest.ts";

test("normalizes OpenClaw contracts, tool metadata, and activation without loading runtime code", () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-openclaw-manifest-"));
  try {
    writeFileSync(join(root, "openclaw.plugin.json"), JSON.stringify({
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
