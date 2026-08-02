import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { collectCapabilityCatalog } from "./capability-catalog.ts";

test("discovers a manual-only Skill owned by a disabled plugin without creating a session", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-capability-catalog-"));
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  const plugin = join(project, ".pi", "extensions", "sample-plugin");
  const skillDir = join(plugin, "skills", "sample");
  try {
    mkdirSync(skillDir, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: sample-skill\ndescription: Sample capability\ndisable-model-invocation: true\n---\n", "utf8");
    writeFileSync(join(plugin, "plugin.json"), JSON.stringify({
      id: "sample-plugin",
      name: "Sample Plugin",
      skills: ["./skills/sample/SKILL.md"],
      capabilitySets: [{ id: "sample", skills: ["sample-skill"], mcpServers: ["main"], tools: ["lookup"] }],
      mcp: {
        servers: {
          main: {
            transport: "stdio",
            command: "node",
            toolLoading: "deferred",
            tools: [{ name: "lookup", description: "Look up records", inputSchema: { type: "object" } }]
          }
        }
      }
    }), "utf8");
    const settingsManager = SettingsManager.create(project, agentDir, { projectTrusted: true });
    const catalog = await collectCapabilityCatalog({ cwd: project, agentDir, settingsManager, skills: [] });
    const skill = catalog.find((item) => item.skillName === "sample-skill");
    assert.equal(skill?.pluginEnabled, false);
    assert.equal(skill?.availability, "plugin-disabled");
    assert.equal(skill?.manualOnly, true);
    assert.deepEqual(skill?.toolNames, ["mcp__sample_plugin__main__lookup"]);
    assert.equal(skill?.usesDeferredToolSearch, false);

    mkdirSync(join(project, ".pi"), { recursive: true });
    writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({
      plugins: { entries: { "sample-plugin": { enabled: true } } }
    }), "utf8");
    const enabledCatalog = await collectCapabilityCatalog({ cwd: project, agentDir, settingsManager, skills: [] });
    assert.equal(enabledCatalog.find((item) => item.skillName === "sample-skill")?.availability, "available");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("keeps MCP tools scoped to the matching plugin path when IDs collide", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-capability-scope-"));
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  const globalPlugin = join(agentDir, "extensions", "global-sample");
  const projectPlugin = join(project, ".pi", "extensions", "project-sample");
  const manifest = (tool: string) => JSON.stringify({
    id: "shared-id",
    mcp: {
      servers: {
        main: {
          transport: "stdio",
          command: "node",
          tools: [{ name: tool, inputSchema: { type: "object" } }]
        }
      }
    }
  });
  try {
    mkdirSync(globalPlugin, { recursive: true });
    mkdirSync(projectPlugin, { recursive: true });
    writeFileSync(join(globalPlugin, "plugin.json"), manifest("global_lookup"), "utf8");
    writeFileSync(join(projectPlugin, "plugin.json"), manifest("project_lookup"), "utf8");
    const settingsManager = SettingsManager.create(project, agentDir, { projectTrusted: true });
    const catalog = await collectCapabilityCatalog({ cwd: project, agentDir, settingsManager, skills: [] });
    const globalEntry = catalog.find((item) => item.kind === "plugin" && item.pluginPath === globalPlugin);
    const projectEntry = catalog.find((item) => item.kind === "plugin" && item.pluginPath === projectPlugin);

    assert.deepEqual(globalEntry?.toolNames, ["mcp__shared_id__main__global_lookup"]);
    assert.deepEqual(projectEntry?.toolNames, ["mcp__shared_id__main__project_lookup"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("uses OpenClaw contract tool names for non-MCP plugin capabilities", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-capability-contracts-"));
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  const plugin = join(project, ".pi", "extensions", "runtime-tools");
  try {
    mkdirSync(plugin, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(plugin, "openclaw.plugin.json"), JSON.stringify({
      id: "runtime-tools",
      contracts: { tools: ["runtime_lookup", "runtime_capture"] }
    }), "utf8");
    const settingsManager = SettingsManager.create(project, agentDir, { projectTrusted: true });
    const catalog = await collectCapabilityCatalog({ cwd: project, agentDir, settingsManager, skills: [] });
    const entry = catalog.find((item) => item.kind === "plugin" && item.pluginId === "runtime-tools");

    assert.equal(entry?.availability, "plugin-disabled");
    assert.equal(entry?.requiresTools, true);
    assert.deepEqual(entry?.toolNames, ["runtime_lookup", "runtime_capture"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("discovers standalone Skills from static roots", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-capability-skills-"));
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  const skillRoot = join(root, "skills");
  const skillDir = join(skillRoot, "standalone");
  try {
    mkdirSync(skillDir, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: standalone\ndescription: Static Skill\n---\n", "utf8");
    const settingsManager = SettingsManager.create(project, agentDir, { projectTrusted: true });
    const catalog = await collectCapabilityCatalog({ cwd: project, agentDir, settingsManager, skillRoots: [skillRoot] });
    const skill = catalog.find((item) => item.kind === "skill" && item.skillName === "standalone");

    assert.equal(skill?.description, "Static Skill");
    assert.equal(skill?.availability, "available");
    assert.equal(skill?.pluginId, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("keeps an enabled deferred MCP capability selectable before its first schema load", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-capability-pending-"));
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  const plugin = join(project, ".pi", "extensions", "deferred-plugin");
  const skillDir = join(plugin, "skills", "deferred");
  try {
    mkdirSync(skillDir, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: deferred-skill\ndescription: Deferred capability\n---\n", "utf8");
    writeFileSync(join(plugin, "plugin.json"), JSON.stringify({
      id: "deferred-plugin",
      skills: ["./skills/deferred/SKILL.md"],
      capabilitySets: [{ id: "deferred", skills: ["deferred-skill"], mcpServers: ["main"] }],
      mcp: {
        servers: {
          main: { transport: "stdio", command: "does-not-run-during-catalog-load", toolLoading: "deferred" }
        }
      }
    }), "utf8");
    mkdirSync(join(project, ".pi"), { recursive: true });
    writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({
      plugins: { entries: { "deferred-plugin": { enabled: true } } }
    }), "utf8");

    const settingsManager = SettingsManager.create(project, agentDir, { projectTrusted: true });
    const catalog = await collectCapabilityCatalog({ cwd: project, agentDir, settingsManager, skills: [] });
    const skill = catalog.find((item) => item.skillName === "deferred-skill");

    assert.equal(skill?.availability, "metadata-pending");
    assert.equal(skill?.pendingToolMetadata, true);
    assert.equal(skill?.usesDeferredToolSearch, true);
    assert.deepEqual(skill?.toolNames, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("keeps a broad deferred MCP capability on tool search after schemas are known", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-capability-deferred-search-"));
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  const plugin = join(project, ".pi", "extensions", "search-plugin");
  const skillDir = join(plugin, "skills", "search");
  try {
    mkdirSync(skillDir, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: search-skill\ndescription: Search-loaded capability\n---\n", "utf8");
    writeFileSync(join(plugin, "plugin.json"), JSON.stringify({
      id: "search-plugin",
      skills: ["./skills/search/SKILL.md"],
      capabilitySets: [{ id: "search", skills: ["search-skill"], mcpServers: ["main"] }],
      mcp: {
        servers: {
          main: {
            transport: "stdio",
            command: "node",
            toolLoading: "deferred",
            tools: [
              { name: "lookup", inputSchema: { type: "object" } },
              { name: "capture", inputSchema: { type: "object" } }
            ]
          }
        }
      }
    }), "utf8");
    mkdirSync(join(project, ".pi"), { recursive: true });
    writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({
      plugins: { entries: { "search-plugin": { enabled: true } } }
    }), "utf8");

    const settingsManager = SettingsManager.create(project, agentDir, { projectTrusted: true });
    const catalog = await collectCapabilityCatalog({ cwd: project, agentDir, settingsManager, skills: [] });
    const skill = catalog.find((item) => item.skillName === "search-skill");

    assert.equal(skill?.availability, "available");
    assert.equal(skill?.usesDeferredToolSearch, true);
    assert.deepEqual(skill?.toolNames, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
