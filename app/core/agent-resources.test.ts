import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { agentResources, agentResourceReadPath, markAgentResourceRead, sessionArtifactResource } from "./agent-resources.ts";
import { findCommandDirectoryGuardViolation } from "./directory-guard.ts";
import { authorizeExecutionAsync, evaluateExecutionRequest, resolveExecutionContext } from "./execution-policy.ts";
import { docsReadmeFile } from "./paths.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "./security/runtime.ts";
import { canonicalPath } from "./security/resources.ts";
import { withSecurityContext } from "./security/context.ts";
import { mapCommandResourcePaths } from "./command-paths.ts";
import { writeSourcePermission } from "./security/source-permissions.ts";

function fixture(t: { after(fn: () => void): void }) {
  const home = mkdtempSync(join(tmpdir(), "pinory-agent-resources-"));
  const project = join(home, "project"), global = join(home, "agent"), skill = join(global, "skills", "search skill");
  mkdirSync(project); mkdirSync(join(skill, "references"), { recursive: true }); mkdirSync(join(skill, "scripts"));
  const entry = join(skill, "SKILL.md");
  writeFileSync(entry, "---\nname: search-skill\ndescription: Search fixture\n---\n");
  for (const file of [join(skill, "references", "usage.md"), join(skill, "references", "secrets.md"), join(skill, "scripts", "search.mjs"), join(skill, ".env"), join(skill, "auth.json"), join(global, "auth.json"), join(global, "AGENTS.md")]) writeFileSync(file, "fixture");
  writeProjectRuntimeSettings(project, { directoryRestriction: "project", approvalMode: "smart" });
  t.after(() => { clearSecurityRuntime(project); rmSync(home, { recursive: true, force: true }); });
  const resources = agentResources([entry], { agentDir: global, projectDir: project });
  const request = (resource: string) => markAgentResourceRead({ projectDir: project, source: "pi" as const, capability: "file-read" as const, operation: "read", resource }, resources);
  return { home, project, global, skill, entry, resources, request };
}

test("native Skill resources and host instructions are readable through both authorization layers", async t => {
  const f = fixture(t);
  for (const path of [f.entry, join(f.skill, "references", "usage.md"), join(f.skill, "references", "secrets.md"), join(f.skill, "scripts", "search.mjs"), join(f.global, "AGENTS.md"), docsReadmeFile, resolve(docsReadmeFile, "..", "secrets.md")]) {
    assert.equal(evaluateExecutionRequest(f.request(path)).effect, "allow", path);
    const authorized = await authorizeExecutionAsync(f.request(path));
    assert.equal(authorized.result.effect, "allow", path);
    assert.equal(authorized.result.snapshot.effectiveConstraints.readOnly, true);
    assert.deepEqual(authorized.result.snapshot.effectiveConstraints.roots, [canonicalPath(path)]);
    assert.equal(getSecurityRuntime(f.project).approvals.list().length, 0);
  }
});

test("resource access cannot be copied into writes, other targets, other projects or JSON callers", async t => {
  const f = fixture(t), request = f.request(f.entry);
  assert.ok(agentResourceReadPath(request));
  for (const changed of [
    { ...request, capability: "file-write" as const },
    { ...request, resource: join(f.global, "auth.json") },
    { ...request, projectDir: join(f.home, "another-project") },
    JSON.parse(JSON.stringify(request))
  ]) {
    assert.equal(agentResourceReadPath(changed), undefined);
    assert.equal(evaluateExecutionRequest(changed).effect, "deny");
  }
  for (const target of [join(f.skill, ".env"), join(f.skill, "auth.json"), join(f.global, "auth.json"), join(f.home, "outside.txt")]) {
    assert.equal(agentResourceReadPath(f.request(target)), undefined);
    await assert.rejects(authorizeExecutionAsync(f.request(target)), /范围|目录|私有/);
  }
  writeSourcePermission(f.project, { kind: "agent", id: "project-agent" }, "files-read", "deny");
  await assert.rejects(authorizeExecutionAsync(request), /禁止/);
});

test("removing a Skill from the native catalog immediately removes its resource access", t => {
  const f = fixture(t);
  const request = markAgentResourceRead({ ...f.request(f.entry) }, agentResources([], { agentDir: f.global }));
  assert.equal(agentResourceReadPath(request), undefined);
  assert.equal(evaluateExecutionRequest(request).effect, "deny");
});

test("Skill symlinks cannot expose sibling private files", t => {
  const f = fixture(t), outside = join(f.home, "private");
  mkdirSync(outside); writeFileSync(join(outside, "secret.txt"), "private");
  symlinkSync(outside, join(f.skill, "references", "escape"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(agentResourceReadPath(f.request(join(f.skill, "references", "escape", "secret.txt"))), undefined);
});

test("resource reads keep a parent's read-only ceiling without expanding subsequent business operations", async t => {
  const f = fixture(t);
  await withSecurityContext({ projectDir: f.project, constraints: { roots: [f.project], readOnly: true } }, async () => {
    await authorizeExecutionAsync(f.request(f.entry));
    assert.equal(resolveExecutionContext({ projectDir: f.project }).constraints?.readOnly, true);
    await assert.rejects(authorizeExecutionAsync({ projectDir: f.project, source: "pi", capability: "file-write", resource: join(f.project, "note.txt") }), /只允许读取/);
  });
});

test("network URLs are not disk paths, while local paths around them remain checked", t => {
  const f = fixture(t);
  for (const command of [
    'curl "https://api.github.com/search/repositories?q=created:%3E2026-06-14&sort=stars&order=desc&per_page=15"',
    "Invoke-RestMethod -Uri 'https://api.github.com/search/repositories?q=created:%3E2026-06-14&sort=stars'",
    'node -e "fetch(\'https://example.test/a\')"',
    'curl "wss://example.test/socket?q=/tmp/file&drive=C:/example"'
  ]) assert.equal(findCommandDirectoryGuardViolation(f.project, command), undefined, command);
  const outside = join(f.home, "private.txt");
  for (const command of [
    `curl "https://example.test" -o "${outside}"`,
    `curl https://example.test; Get-Content "${outside}"`,
    `curl https://example.test;cat\${IFS}${outside}`,
    `Get-Content "${pathToFileURL(outside)}"`
  ]) assert.ok(findCommandDirectoryGuardViolation(f.project, command), command);
});

test("external Skill code is accepted only as a program operand; reads cannot authorize later writes", t => {
  const f = fixture(t), script = join(f.skill, "scripts", "search.mjs");
  for (const command of [`node "${script}" search github`, `Get-Content '${f.entry}'`, `rg '权限' "${docsReadmeFile}"`])
    assert.equal(findCommandDirectoryGuardViolation(f.project, command, f.resources), undefined, command);
  for (const command of [
    `Remove-Item "${script}"`, `node "${script}" --output "${script}"`,
    `Get-Content "${f.entry}"; Remove-Item "${f.entry}"`,
    `Get-Content "${f.entry}" > "${f.entry}"`, `Get-Content "${join(f.skill, ".env")}"`,
    `rg --hidden . "${f.skill}"`, `node -e "0" "${script}"`
  ]) assert.ok(findCommandDirectoryGuardViolation(f.project, command, f.resources), command);
});

test("virtual Runner path mapping changes only resource operands and preserves quoting", t => {
  const f = fixture(t), script = join(f.skill, "scripts", "search.mjs");
  const mapped = mapCommandResourcePaths(`node "${script}" query https://example.test`, [{ source: f.skill, target: "/pinory/agent-resources/search" }]);
  assert.equal(mapped, 'node "/pinory/agent-resources/search/scripts/search.mjs" query https://example.test');
  assert.equal(mapCommandResourcePaths('node "relative.mjs"', [{ source: resolve(f.skill), target: "/pinory/skill" }]), 'node "relative.mjs"');
});

test("project rule files and tool artifacts are readable without exposing private directories", async t => {
  const f = fixture(t);
  const artifacts = ["tmp/mcp-results/mcp-result-12345678-1234-1234-1234-123456789abc.json",
    `tmp/tool-results/tool-result-${"a".repeat(64)}.txt`, `media-cache/${"a".repeat(24)}.png`];
  for (const name of ["SYSTEM.md", "APPEND_SYSTEM.md", ...artifacts]) {
    const path = join(f.project, ".pi", name);
    mkdirSync(resolve(path, ".."), { recursive: true }); writeFileSync(path, "fixture");
  }
  const resources = agentResources([], { agentDir: f.global, projectDir: f.project });
  for (const name of ["SYSTEM.md", "APPEND_SYSTEM.md", ...artifacts])
    assert.equal((await authorizeExecutionAsync(markAgentResourceRead({ projectDir: f.project, capability: "file-read", source: "pi", resource: join(f.project, ".pi", name) }, resources))).result.effect, "allow");
  for (const name of ["settings.json", "auth.json", "tmp/mcp-results/private.json", "tmp/tool-results", "media-cache/token.png", "data/plugin.example/store.db"])
    assert.equal(agentResourceReadPath(markAgentResourceRead({ projectDir: f.project, capability: "file-read", source: "pi", resource: join(f.project, ".pi", name) }, resources)), undefined, name);
  const outside = join(f.home, "private"); mkdirSync(outside);
  writeFileSync(join(outside, "b".repeat(24) + ".png"), "private");
  symlinkSync(outside, join(f.project, ".pi", "media-cache", "escape"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(agentResourceReadPath(markAgentResourceRead({ projectDir: f.project, capability: "file-read", source: "pi", resource: join(f.project, ".pi", "media-cache", "escape", "b".repeat(24) + ".png") }, resources)), undefined);
  const privateRoot = join(f.project, ".pi", "data", "private");
  mkdirSync(privateRoot, { recursive: true });
  const image = "c".repeat(24) + ".png";
  writeFileSync(join(privateRoot, image), "private");
  rmSync(join(f.project, ".pi", "media-cache"), { recursive: true, force: true });
  symlinkSync(privateRoot, join(f.project, ".pi", "media-cache"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(agentResourceReadPath(markAgentResourceRead({ projectDir: f.project, capability: "file-read", source: "pi", resource: join(f.project, ".pi", "media-cache", image) }, agentResources([], { projectDir: f.project }))), undefined);
});

test("native temporary output is only readable by the session that produced it", async t => {
  const f = fixture(t), file = join(tmpdir(), `pi-powershell-${randomBytes(8).toString("hex")}.log`);
  writeFileSync(file, "native output"); t.after(() => rmSync(file, { force: true }));
  const branch = () => [{ type: "message", message: { role: "toolResult", toolName: "powershell", details: { fullOutputPath: file } } }];
  const resources = sessionArtifactResource(file, f.project, branch);
  assert.equal(resources.length, 1);
  assert.equal(sessionArtifactResource(file, f.project, () => [{ message: { role: "bashExecution", fullOutputPath: file } }]).length, 1);
  assert.equal((await authorizeExecutionAsync(markAgentResourceRead({ projectDir: f.project, capability: "file-read", source: "pi", resource: file }, resources))).result.effect, "allow");
  assert.deepEqual(sessionArtifactResource(file, f.project, () => []), []);
  assert.deepEqual(sessionArtifactResource(join(f.global, "auth.json"), f.project, () => [{ message: { role: "toolResult", toolName: "bash", details: { fullOutputPath: join(f.global, "auth.json") } } }]), []);
});
