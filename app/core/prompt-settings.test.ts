import { flushSecurityAuditLogs } from "./security/audit.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { createPinoryResourceOptions, resolveAgentPromptLayers } from "./resource-policy.ts";
import { readPromptSettings, savePromptSettings, type PromptDirectories } from "./prompt-settings.ts";
import { promptFileNames, promptKinds, type PromptKind, type WritablePromptScope } from "../shared/prompt-settings.ts";
import { resourcePromptsDir } from "./paths.ts";
import { disabledBuiltinExtensions } from "../../tests/fixtures/extension-settings.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pinory-prompt-settings-"));
  const directories: PromptDirectories = { builtin: join(root, "builtin"), global: join(root, "global"), project: join(root, "project", ".pi") };
  for (const directory of Object.values(directories)) mkdirSync(directory, { recursive: true });
  writeFileSync(join(directories.global, "settings.json"), JSON.stringify(disabledBuiltinExtensions()));
  return { root, directories, cleanup: async () => { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); } };
}
function change(directories: PromptDirectories, kind: PromptKind, scope: WritablePromptScope, content: string) {
  const file = readPromptSettings(directories).find(file => file.kind === kind && file.scope === scope)!;
  return { kind, scope, content, revision: file.revision };
}

test("blank saves remove each file and reveal global then builtin rules without touching other files", async () => {
  const { directories, cleanup } = fixture();
  try {
    for (const kind of promptKinds) for (const [scope, directory] of Object.entries(directories)) {
      writeFileSync(join(directory, promptFileNames[kind][0]!), `${scope}-${kind}`);
    }
    writeFileSync(join(directories.project, "settings.json"), '{"untouched":true}');
    for (const kind of promptKinds) {
      savePromptSettings(directories, [change(directories, kind, "project", " \n\t")]);
      assert.equal(existsSync(join(directories.project, promptFileNames[kind][0]!)), false);
      assert.equal(readPromptSettings(directories).find(file => file.kind === kind && file.scope === "global")?.content, `global-${kind}`);
      const globalReset = savePromptSettings(directories, [change(directories, kind, "global", "")]);
      assert.equal(globalReset.globalChanged, true);
      assert.equal(existsSync(join(directories.global, promptFileNames[kind][0]!)), false);
      assert.equal(globalReset.files.find(file => file.kind === kind && file.scope === "builtin")?.content, `builtin-${kind}`);
    }
    assert.equal(readFileSync(join(directories.project, "settings.json"), "utf8"), '{"untouched":true}');
  } finally { await cleanup(); }
});

test("lowercase files are editable and reset removes both supported aliases", async () => {
  const { directories, cleanup } = fixture();
  try {
    writeFileSync(join(directories.project, "agents.md"), "lowercase");
    assert.equal(readPromptSettings(directories).find(file => file.kind === "agents" && file.scope === "project")?.content, "lowercase");
    savePromptSettings(directories, [change(directories, "agents", "project", "updated")]);
    assert.equal(readFileSync(join(directories.project, "agents.md"), "utf8"), "updated");
    writeFileSync(join(directories.project, "AGENTS.md"), "uppercase");
    savePromptSettings(directories, [change(directories, "agents", "project", "")]);
    assert.equal(existsSync(join(directories.project, "agents.md")), false);
    assert.equal(existsSync(join(directories.project, "AGENTS.md")), false);
  } finally { await cleanup(); }
});

test("stale edits and invalid batch entries cannot overwrite existing rules", async () => {
  const { directories, cleanup } = fixture();
  try {
    const first = change(directories, "agents", "project", "old draft");
    writeFileSync(join(directories.project, "AGENTS.md"), "external edit");
    assert.throws(() => savePromptSettings(directories, [change(directories, "system", "project", "new"), first]), /其它位置修改/);
    assert.equal(existsSync(join(directories.project, "SYSTEM.md")), false);
    assert.equal(readFileSync(join(directories.project, "AGENTS.md"), "utf8"), "external edit");
    for (const invalid of [
      { ...first, scope: "builtin" }, { ...first, kind: "../settings.json" }, { ...first, content: 3 },
      { ...first, content: "a".repeat(256 * 1024 + 1) }
    ]) assert.throws(() => savePromptSettings(directories, [change(directories, "append", "global", "new"), invalid]));
    assert.equal(existsSync(join(directories.global, "APPEND_SYSTEM.md")), false);
  } finally { await cleanup(); }
});

test("isolated projects may read inherited global rules but cannot save global rules", async () => {
  const { directories, cleanup } = fixture();
  try {
    writeFileSync(join(directories.global, "AGENTS.md"), "global rules");
    const global = change(directories, "agents", "global", "blocked edit");
    assert.throws(() => savePromptSettings(directories, [global], { allowGlobal: false }), error =>
      error instanceof Error && "statusCode" in error && error.statusCode === 403);
    assert.equal(readFileSync(join(directories.global, "AGENTS.md"), "utf8"), "global rules");
    const inherited = readPromptSettings(directories).find(file => file.kind === "agents" && file.scope === "global");
    assert.equal(inherited?.content, "global rules");
    assert.equal(inherited?.scope, "global");
  } finally { await cleanup(); }
});

test("unchanged saves do not rewrite files or request an Agent configuration reload", async () => {
  const { directories, cleanup } = fixture();
  try {
    writeFileSync(join(directories.global, "AGENTS.md"), "stable prefix\r\n");
    const result = savePromptSettings(directories, [change(directories, "agents", "global", "stable prefix\r\n")]);
    assert.equal(result.changed, false);
    assert.equal(result.globalChanged, false);
    assert.equal(readFileSync(join(directories.global, "AGENTS.md"), "utf8"), "stable prefix\r\n");
    assert.equal(savePromptSettings(directories, []).changed, false);
  } finally { await cleanup(); }
});

test("empty saves do not create directories and runtime deduplicates identical rules", async () => {
  const { root, directories, cleanup } = fixture();
  try {
    rmSync(directories.project, { recursive: true });
    assert.equal(savePromptSettings(directories, [change(directories, "agents", "project", "")]).changed, false);
    assert.equal(existsSync(directories.project), false);
    writeFileSync(join(directories.builtin, "AGENTS.md"), "builtin");
    writeFileSync(join(directories.global, "AGENTS.md"), "same rule");
    mkdirSync(directories.project);
    writeFileSync(join(directories.project, "AGENTS.md"), "same rule");
    writeFileSync(join(directories.project, "APPEND_SYSTEM.md"), "extra");
    writeFileSync(join(directories.global, "APPEND_SYSTEM.md"), "extra");
    const cwd = join(root, "project");
    const settingsManager = SettingsManager.create(cwd, directories.global, { projectTrusted: true });
    const options = await createPinoryResourceOptions({ cwd, agentDir: directories.global, settingsManager });
    assert.equal(options.appendSystemPrompt?.filter(section => section === "same rule").length, 1);
    assert.equal(options.appendSystemPrompt?.filter(section => section === "extra").length, 1);
  } finally { await cleanup(); }
});

test("deleting project and global AGENTS changes the actual runtime prompt and preserves stable bytes between loads", async () => {
  const { root, directories, cleanup } = fixture();
  try {
    const cwd = join(root, "project");
    writeFileSync(join(directories.global, "AGENTS.md"), "GLOBAL_RULE_UNIQUE");
    writeFileSync(join(directories.project, "AGENTS.md"), "PROJECT_RULE_UNIQUE");
    const settingsManager = SettingsManager.create(cwd, directories.global, { projectTrusted: true });
    const load = () => createPinoryResourceOptions({ cwd, agentDir: directories.global, settingsManager });
    const initial = await load(), repeat = await load();
    assert.equal(initial.systemPrompt, repeat.systemPrompt);
    assert.deepEqual(initial.appendSystemPrompt, repeat.appendSystemPrompt);
    assert.ok(initial.appendSystemPrompt?.includes("PROJECT_RULE_UNIQUE"));
    assert.ok(initial.appendSystemPrompt?.includes("GLOBAL_RULE_UNIQUE"));
    savePromptSettings(directories, [change(directories, "agents", "project", "")]);
    const inherited = await load();
    assert.ok(!inherited.appendSystemPrompt?.includes("PROJECT_RULE_UNIQUE"));
    assert.ok(inherited.appendSystemPrompt?.includes("GLOBAL_RULE_UNIQUE"));
    savePromptSettings(directories, [change(directories, "agents", "global", "")]);
    const defaults = await load();
    assert.ok(!defaults.appendSystemPrompt?.includes("GLOBAL_RULE_UNIQUE"));
    assert.ok(!defaults.appendSystemPrompt?.some(section => section.includes("提醒用户初始化")));
    assert.equal(readFileSync(join(resourcePromptsDir, "AGENTS.md"), "utf8").trim(), "", "public rules must not define an Agent identity or require initialization");
    assert.equal(defaults.systemPrompt, initial.systemPrompt);
  } finally { await cleanup(); }
});

test("SYSTEM selects one layer, falls back for whitespace and keeps APPEND additive", async () => {
  const { root, directories, cleanup } = fixture();
  try {
    const cwd = join(root, "project");
    const builtin = readFileSync(join(resourcePromptsDir, "SYSTEM.md"), "utf8").trim();
    writeFileSync(join(directories.builtin, "SYSTEM.md"), builtin);
    writeFileSync(join(directories.global, "SYSTEM.md"), "GLOBAL_SYSTEM_UNIQUE");
    writeFileSync(join(directories.project, "SYSTEM.md"), "PROJECT_SYSTEM_UNIQUE");
    writeFileSync(join(directories.global, "APPEND_SYSTEM.md"), "GLOBAL_APPEND_UNIQUE");
    writeFileSync(join(directories.project, "APPEND_SYSTEM.md"), "PROJECT_APPEND_UNIQUE");
    writeFileSync(join(directories.global, "AGENTS.md"), "GLOBAL_AGENT_RULE_UNIQUE");
    writeFileSync(join(directories.project, "AGENTS.md"), "PROJECT_AGENT_RULE_UNIQUE");
    const settingsManager = SettingsManager.create(cwd, directories.global, { projectTrusted: true });
    const load = () => createPinoryResourceOptions({ cwd, agentDir: directories.global, settingsManager });
    const project = await load(), repeat = await load();
    const botLayers = resolveAgentPromptLayers(cwd, directories.global);
    assert.equal(project.systemPrompt, "PROJECT_SYSTEM_UNIQUE");
    assert.equal(botLayers.systemPrompt, "PROJECT_SYSTEM_UNIQUE");
    assert.equal(repeat.systemPrompt, project.systemPrompt);
    assert.deepEqual(repeat.appendSystemPrompt, project.appendSystemPrompt);
    assert.ok(botLayers.appendSystemPrompt.includes("GLOBAL_APPEND_UNIQUE"));
    assert.ok(botLayers.appendSystemPrompt.includes("PROJECT_APPEND_UNIQUE"));
    assert.ok(!botLayers.appendSystemPrompt.includes("GLOBAL_AGENT_RULE_UNIQUE"));
    assert.ok(!botLayers.appendSystemPrompt.includes("PROJECT_AGENT_RULE_UNIQUE"));
    assert.deepEqual(botLayers.agentRules, ["GLOBAL_AGENT_RULE_UNIQUE", "PROJECT_AGENT_RULE_UNIQUE"]);
    assert.ok(project.appendSystemPrompt?.includes("GLOBAL_APPEND_UNIQUE"));
    assert.ok(project.appendSystemPrompt?.includes("PROJECT_APPEND_UNIQUE"));
    savePromptSettings(directories, [change(directories, "system", "project", "")]);
    const global = await load();
    assert.equal(global.systemPrompt, "GLOBAL_SYSTEM_UNIQUE");
    writeFileSync(join(directories.project, "SYSTEM.md"), " \n\t");
    writeFileSync(join(directories.global, "SYSTEM.md"), " \n\t");
    const defaults = await load();
    assert.equal(defaults.systemPrompt, builtin);
    assert.deepEqual(defaults.appendSystemPrompt, project.appendSystemPrompt);
  } finally { await cleanup(); }
});
