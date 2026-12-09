import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { defaultAgentPreferences, type ProjectAgent } from "../../shared/agents.ts";
import { botCapabilityIssues, resolveBotLoadout } from "./capabilities.ts";

test("excluding a required private setting leaves other Agent extensions available to the Bot", async () => {
  const project = await mkdtemp(join(tmpdir(), "pinory-bot-extensions-"));
  try {
    for (const id of ["private-config", "ordinary"]) {
      const root = join(project, ".pi", "extensions", id);
      await mkdir(root, { recursive: true });
      await writeFile(join(root, "plugin.json"), JSON.stringify({
        id, name: id, runtimeEntries: ["./entry.mjs"],
        ...(id === "private-config" ? {
          configSchema: { type: "object", required: ["apiKey"], properties: { apiKey: { type: "string" } } },
        } : {}),
      }));
      await writeFile(join(root, "entry.mjs"), "throw new Error('discovery must not run this file');");
    }
    await writeFile(join(project, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: {
      "private-config": { enabled: true, config: { apiKey: "author-private-value" } },
      ordinary: { enabled: true },
    } } }));
    const agent: ProjectAgent = {
      ...defaultAgentPreferences("Source"), id: "source-agent", projectId: "test", isDefault: true, instructions: "",
      extensions: { mode: "select", extensionIds: ["plugin:private-config", "plugin:ordinary"] },
    };
    const issues = botCapabilityIssues(project, agent.extensions);
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.name, "private-config");
    assert.match(issues[0]!.reason, /必填配置「apiKey」/);
    const loadout = await resolveBotLoadout(project, agent);
    assert.deepEqual(loadout.extensions.map(extension => extension.package?.id), ["ordinary"]);
    assert.ok(!loadout.sourceMounts.some(mount => mount.source.includes("private-config")));
  } finally { await rm(project, { recursive: true, force: true }); }
});
