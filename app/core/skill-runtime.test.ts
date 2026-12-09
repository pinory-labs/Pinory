import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { findSkillScriptInvocations, readSkillScriptEnvironments, skillInstructionRevision } from "./skill-runtime.ts";

test("loaded Skills can declare platform dependencies for package-local Python and Node scripts", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-skill-runtime-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skill = join(root, "skills", "order updater");
  const scripts = join(skill, "scripts");
  mkdirSync(scripts, { recursive: true });
  const skillFile = join(skill, "SKILL.md");
  const python = join(scripts, "run.py");
  const launcher = join(scripts, "run.mjs");
  const node = join(scripts, "report.mjs");
  writeFileSync(skillFile, "---\nname: order-updater\ndescription: fixture\n---\n");
  writeFileSync(python, "print('ok')\n");
  writeFileSync(launcher, "console.log('ok')\n");
  writeFileSync(node, "console.log('ok')\n");
  writeFileSync(join(skill, "requirements-linux-x64.lock"), "package==1.0 --hash=sha256:" + "a".repeat(64) + "\n");
  writeFileSync(join(skill, "package-lock.json"), JSON.stringify({ name: "fixture", lockfileVersion: 3, packages: {} }));
  writeFileSync(join(skill, "pinory.runtime.json"), JSON.stringify({ version: 1, scripts: {
    "scripts/run.py": { language: "python", version: "~3.11", dependencies: { lockFiles: { "linux-x64": "requirements-linux-x64.lock" } } },
    "scripts/run.mjs": { language: "node", subprocesses: { python: { language: "python", version: "~3.12", dependencies: { lockFiles: { "linux-x64": "requirements-linux-x64.lock" } } } } },
    "scripts/report.mjs": { language: "node", version: ">=22", dependencies: { lockFiles: { "linux-x64": "package-lock.json" } } }
  } }));

  const skills = [{ id: "order-updater", filePath: skillFile }];
  const pythonRun = findSkillScriptInvocations(`python "${python}" --check`, root, skills);
  assert.equal(pythonRun.length, 1);
  assert.equal(pythonRun[0]?.skillId, "order-updater");
  assert.equal(pythonRun[0]?.scriptRelativePath, "scripts/run.py");
  assert.equal(pythonRun[0]?.environment.dependencies?.lockFiles["linux-x64"], "requirements-linux-x64.lock");
  const packageLauncher = findSkillScriptInvocations(`node "$PWD/skills/order updater/scripts/run.mjs" execute-order`, root, skills);
  assert.equal(packageLauncher[0]?.scriptRelativePath, "scripts/run.mjs");
  assert.equal(packageLauncher[0]?.environment.subprocesses?.python?.language, "python");
  const containerLauncher = findSkillScriptInvocations('node "/workspace/skills/order updater/scripts/run.mjs" execute-order', root, skills, root);
  assert.equal(containerLauncher[0]?.skillId, "order-updater");
  assert.equal(containerLauncher[0]?.scriptRelativePath, "scripts/run.mjs");
  assert.equal(containerLauncher[0]?.environment.subprocesses?.python?.language, "python");
  assert.equal(findSkillScriptInvocations(`node "${node}"`, root, skills)[0]?.environment.language, "node");
  assert.deepEqual(findSkillScriptInvocations(`python "${python}"`, root, []), []);
});

test("Skill runtime manifests reject paths that could escape the package", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-skill-runtime-invalid-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "pinory.runtime.json"), JSON.stringify({ version: 1, scripts: {
    "../outside.py": { language: "python" }
  } }));
  assert.throws(() => readSkillScriptEnvironments(root), /package-relative/);
});

test("loaded Skills can select a .NET runtime for a packaged DLL (not for a build command)", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-skill-dotnet-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const filePath = join(root, "SKILL.md");
  writeFileSync(filePath, "fixture");
  writeFileSync(join(root, "worker.dll"), "fixture");
  writeFileSync(join(root, "pinory.runtime.json"), JSON.stringify({ version: 1, scripts: {
    "worker.dll": { language: "dotnet-aspnetcore", version: "10.0" }
  } }));
  const skills = [{ id: "web-fixture", filePath }];
  assert.equal(findSkillScriptInvocations("dotnet ./worker.dll", root, skills)[0]?.environment.language, "dotnet-aspnetcore");
  assert.equal(findSkillScriptInvocations("dotnet exec ./worker.dll", root, skills)[0]?.scriptRelativePath, "worker.dll");
  assert.deepEqual(findSkillScriptInvocations("dotnet build ./worker.dll", root, skills), []);
});

test("changed Skill instructions stop the script before execution and identify the fresh-read action", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-skill-revision-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skill = join(root, "skills", "order-updater");
  const scripts = join(skill, "scripts");
  mkdirSync(scripts, { recursive: true });
  const skillFile = join(skill, "SKILL.md"), script = join(scripts, "run.py");
  writeFileSync(skillFile, "---\nname: order-updater\ndescription: old\n---\n");
  writeFileSync(script, "print('must not run')\n");
  writeFileSync(join(skill, "pinory.runtime.json"), JSON.stringify({ version: 1, scripts: {
    "scripts/run.py": { language: "python" }
  } }));
  const loaded = [{ id: "order-updater", filePath: skillFile, loadedInstructionRevision: skillInstructionRevision(skillFile) }];
  writeFileSync(skillFile, "---\nname: order-updater\ndescription: new\n---\n");
  assert.throws(() => findSkillScriptInvocations(`python "${script}"`, root, loaded), {
    message: /changed after this Agent loaded it; command was not started.*Read the current Skill instructions/
  });
});
