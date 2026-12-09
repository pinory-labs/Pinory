import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inspect } from "node:util";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { extensionDataPath } from "../../../resources/extension-runtime/extension-data.ts";
import { resolveRuntimeInstallation } from "../../../resources/extension-runtime/runtime-environment.mjs";
import { pythonDependencyLockHash } from "../../../resources/extension-runtime/runtime-manager.mjs";
import { defaultAgentPreferences } from "../../shared/agents.ts";
import { authorizeExecutionAsync } from "../execution-policy.ts";
import { prepareExtensionCommand } from "../extension-environment.ts";
import { runtimeDir } from "../paths.ts";
import { writeProjectRuntimeSettings } from "../project-settings.ts";
import { flushSecurityAuditLogs } from "../security/audit.ts";
import { createPinoryBashOperations } from "../security/pi-bash.ts";
import { runContainerCommand } from "../security/sandbox/container-command.ts";
import { resolveContainerEngineAsync } from "../security/sandbox/container-engine.ts";
import { containerNodeRuntime, containerSourcePath, resolveContainerUser } from "../security/sandbox/docker.ts";
import { projectContainerName, projectContainers } from "../security/sandbox/project-containers.ts";
import { botContainerRoot } from "../security/sandbox/task-workspace.ts";
import { extensionDependencyTarget } from "../security/sandbox/extension-data-storage.ts";
import { executeBotAgent } from "./agent-execution.ts";
import { resolveBotLoadout, type BotExecutionAssets } from "./capabilities.ts";
import { IsolatedBotWorkspace } from "./workspace.ts";

const python = resolveRuntimeInstallation(runtimeDir, "python", "linux", process.arch);
test("Agent and Bot execute the same Skill with its Linux Node and legacy Python dependencies", {
  skip: (!process.env.PINORY_TEST_SUPERVISOR_IMAGE || !python) && "Requires a test Runner image and shared Linux Python",
  timeout: 200_000,
}, async t => {
  const engine = await resolveContainerEngineAsync();
  assert.ok(engine);
  const project = await mkdtemp(join(tmpdir(), "pinory-skill-bot-"));
  const id = "bot-skill-proof", root = join(project, ".pi", "skills", id);
  const skillFile = join(root, "SKILL.md"), data = extensionDataPath(project, id, "skill");
  const nodeFile = "node-deps.json", pythonFile = "requirements.lock";
  const lock = "# offline fixture\n";
  t.after(async () => {
    try {
      await projectContainers.removeProject(botContainerRoot(project), engine);
      await projectContainers.removeProject(project, engine);
    } finally {
      await projectContainers.close();
      await flushSecurityAuditLogs();
      await rm(project, { recursive: true, force: true });
    }
  });
  try {
    await mkdir(join(root, "vendor"), { recursive: true });
    await mkdir(data, { recursive: true });
    writeProjectRuntimeSettings(project, { executionMode: "project-isolated", approvalMode: "trusted" });
    const packageJson = { name: "skill-proof", version: "1.0.0", type: "module", dependencies: { "skill-helper": "file:vendor" } };
    const nodeLock = { ...packageJson, lockfileVersion: 3, packages: {
      "": packageJson, "node_modules/skill-helper": { resolved: "vendor", link: true },
      vendor: { name: "skill-helper", version: "1.0.0" },
    } };
    const check = (version: string) => `import helper from "skill-helper"; console.log(helper + " ${version}");`;
    await Promise.all([
      writeFile(skillFile, `---\nname: ${id}\ndescription: Run the fixture commands.\n---\n`),
      writeFile(join(root, "pinory.runtime.json"), JSON.stringify({ version: 1, scripts: {
        "report.mjs": { language: "node", dependencies: { lockFiles: { default: nodeFile } } },
        "check.py": { language: "python", version: python!.version, dependencies: { lockFiles: { default: pythonFile } } },
      } })),
      writeFile(join(root, "package.json"), JSON.stringify(packageJson)),
      writeFile(join(root, nodeFile), JSON.stringify(nodeLock)),
      writeFile(join(root, "vendor", "package.json"), '{"name":"skill-helper","version":"1.0.0","main":"index.cjs"}'),
      writeFile(join(root, "vendor", "index.cjs"), "module.exports = 'skill-node-proof';"),
      writeFile(join(root, "report.mjs"), check("v1")),
      writeFile(join(root, pythonFile), lock),
      writeFile(join(root, "check.py"), [
        "import sys, subprocess",
        "from pathlib import Path",
        "root = Path(sys.prefix)",
        "print(subprocess.check_output([root / 'bin' / 'fixture'], text=True).strip())",
        `print('author-data=' + str(Path('/workspace/.pi/data/skill.${id}/author.txt').exists()))`,
      ].join("\n")),
      writeFile(join(data, "author.txt"), "not shared"),
    ]);
    const authorization = await authorizeExecutionAsync({ projectDir: project, source: "pi", capability: "command-execute",
      operation: "bash", command: "python", constraints: { cwd: project, network: "deny" } });
    const prepared = await prepareExtensionCommand({ projectDir: project, extensionKind: "skill", extensionId: id,
      packageRoot: root, command: "python", environment: { language: "python", version: python!.version }, authorization });
    const runtime = { executable: prepared.executable, version: python!.version };
    const hash = pythonDependencyLockHash(Buffer.from(lock), runtime, "linux", process.arch);
    const mount = prepared.readOnlyMounts.find(item => item.target === extensionDependencyTarget(id, "skill"));
    assert.ok(mount);
    const physical = `${containerSourcePath(mount.source, project)}/python/${hash}`;
    const logical = `${mount.target}/python/${hash}`;
    // Build the historical on-disk format at its backing location. A real
    // console-script shebang must still point to the original logical venv.
    const seed = await runContainerCommand(engine, ["exec", "--user", resolveContainerUser({}, project), projectContainerName(project),
      containerNodeRuntime().target, "-e", `
      const fs=require('node:fs'), cp=require('node:child_process'), path=require('node:path');
      const [exe, physical, logical, hash, version] = process.argv.slice(1);
      fs.mkdirSync(path.dirname(physical),{recursive:true});
      cp.execFileSync(exe, ['-m','venv','--without-pip',physical], {stdio:'inherit'});
      fs.writeFileSync(physical+'/.ready',JSON.stringify({lockHash:hash,runtime:{executable:exe,version}}));
      fs.writeFileSync(physical+'/bin/fixture','#!'+logical+'/bin/python\\nprint("legacy-python-proof")\\n',{mode:0o755});
    `, runtime.executable, physical, logical, hash, runtime.version], 30_000);
    assert.equal(seed.code, 0, seed.stderr);
    const bash = createPinoryBashOperations({ projectDir: project, source: "pi",
      skillFiles: () => [skillFile], skillPackages: () => [{ id, filePath: skillFile }] });
    const runAgent = async (command: string) => {
      const chunks: Buffer[] = [];
      const result = await bash.exec(command, project, { onData: chunk => chunks.push(Buffer.from(chunk)), timeout: 60 });
      const text = Buffer.concat(chunks).toString();
      assert.equal(result.exitCode, 0, text);
      return text;
    };
    const local = `/workspace/.pi/skills/${id}`;
    assert.match(await runAgent(`node '${local}/report.mjs'`), /skill-node-proof v1/);
    assert.match(await runAgent(`python '${local}/check.py'`), /legacy-python-proof\s+author-data=True/);
    const agent = { ...defaultAgentPreferences("Skill proof", ""), id: "skill-proof", projectId: "author", isDefault: true,
      instructions: "", extensions: { mode: "select" as const, extensionIds: [`skill:${id}`] } };
    const runBot = async (assets: BotExecutionAssets, command?: string) => {
      const signal = AbortSignal.timeout(55_000), model = fauxProvider().getModel();
      let answer = "", step = 0;
      await executeBotAgent({ name: agent.name, description: "", instructions: "",
        model: { provider: model.provider, id: model.id, connectionHash: "test" } }, { text: "Generate report" }, signal, {
        model, inputBudget: Infinity, assertSource() {},
        workspace: () => IsolatedBotWorkspace.open({ assets, signal, assertSource() {}, authorizeCommand: async () => {},
          references: [], attachments: [] }),
        complete: async context => {
          if (command && step++ === 0) return fauxAssistantMessage(fauxToolCall("bash", { command }), { stopReason: "toolUse" });
          if (command) {
            const last = context.messages.at(-1);
            assert.equal(last?.role, "toolResult");
            assert.equal(last.isError, false, JSON.stringify(last));
            answer = last.content.flatMap(item => item.type === "text" ? [item.text] : []).join("\n");
          }
          return fauxAssistantMessage("OK");
        },
      });
      return answer;
    };
    const assets = await resolveBotLoadout(project, agent);
    const dir = assets.skills[0]!.path.slice(0, -"/SKILL.md".length);
    assert.match(await runBot(assets, `node '${dir}/report.mjs' && python '${dir}/check.py'`),
      /skill-node-proof v1\s+legacy-python-proof\s+author-data=False/);
    await writeFile(join(root, "report.mjs"), check("v2"));
    const updated = await resolveBotLoadout(project, agent);
    assert.match(await runBot(updated, `node '${dir}/report.mjs'`), /skill-node-proof v2/);
  } catch (error) {
    // A failing Docker cleanup must not hide the stage that actually failed.
    t.diagnostic(inspect(error, { depth: 5 }));
    throw error;
  }
});
