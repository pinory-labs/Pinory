// Bundle to <isolated-root>/build/server/probe.mjs, with resources/node_modules
// available in that root. Run only in a disposable test installation on Linux.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectRoot, agentDir, resourceAppsDir } from "../../app/core/paths.ts";
import { agentResources } from "../../app/core/agent-resources.ts";
import { agentCommandResourcePaths } from "../../app/core/command-paths.ts";
import { writeProjectRuntimeSettings } from "../../app/core/project-settings.ts";
import { assertNativePathInput } from "../../resources/extension-runtime/path.ts";
import { authorizeExecutionAsync } from "../../app/core/execution-policy.ts";
import { createMcpAuthorizer } from "../../app/core/mcp-authorization.ts";
import { createMcpConnection } from "../../app/core/mcp-client.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "../../app/core/security/runtime.ts";
import { ExecutionRunner } from "../../app/core/security/runner.ts";

assert.equal(process.platform, "linux");
assert.ok(projectRoot.startsWith("/tmp/pinory-host-proof-"), "Use an isolated test installation");
const project = join(projectRoot, "home/project"), checks: string[] = [];
mkdirSync(join(project, ".pi"), { recursive: true }); mkdirSync(agentDir, { recursive: true });
writeFileSync(join(agentDir, "AGENTS.md"), "Fixture rules");
writeProjectRuntimeSettings(project, { executionMode: "project-isolated", approvalMode: "trusted" });
writeFileSync(join(project, ".pi/settings.json"), JSON.stringify({ pinory: { approvalMode: "trusted" }, apps: { entries: { "pinory-browser": { enabled: true } } } }));
for (const value of ["F:/outside/a.mjs", "C:\\outside\\file", "/data/project/F:/outside"]) assert.throws(() => assertNativePathInput(value), /Windows paths/);
assert.doesNotThrow(() => assertNativePathInput("/data/project/http:/127.0.0.1/mcp"));
checks.push("Linux rejects real Windows drives and accepts URL-shaped Unix filenames");
const command = `node --input-type=module <<'NODE'
const request = new Request('http://127.0.0.1/mcp', {});
console.log(request.url);
NODE`;
const resources = agentResources([], { projectDir: project });
assert.deepEqual(agentCommandResourcePaths(command, project, resources), []);
assert.deepEqual(agentCommandResourcePaths(command + "\ncat /outside/private.txt", project, resources), []);
const authorization = await authorizeExecutionAsync({ projectDir: project, source: "pi", capability: "command-execute", command, operation: "bash", constraints: { cwd: project } });
const result = await new ExecutionRunner(getSecurityRuntime(project).broker).run({ executable: command, shell: true, cwd: project, authorization });
assert.equal(result.code, 0, result.stderr); assert.equal(result.stdout.trim(), "http://127.0.0.1/mcp");
checks.push("Original URL heredoc runs in the sandbox without shell-text path restrictions");
const pkg = join(project, ".pi/apps/code-fixture"); mkdirSync(pkg, { recursive: true });
writeFileSync(join(pkg, "app.json"), JSON.stringify({ id: "code-fixture" })); writeFileSync(join(pkg, "runtime.mjs"), "export const fixture=42;");
writeFileSync(join(pkg, "auth.json"), "private");
for (const source of ["system", "pi", "app"] as const) {
  const request = { projectDir: project, source, capability: "file-read" as const, resource: join(pkg, "runtime.mjs") };
  assert.equal((await authorizeExecutionAsync(request)).result.snapshot.effectiveConstraints.readOnly, true);
  await assert.rejects(authorizeExecutionAsync({ ...request, capability: "file-write" }));
  await assert.rejects(authorizeExecutionAsync({ ...request, resource: join(pkg, "auth.json") }));
}
checks.push("Linux Agent, user and App source reads work; installed writes and credentials are denied");
const pluginPath = join(resourceAppsDir, "pinory-browser");
const authorize = createMcpAuthorizer({ extensionKind: "app", pluginId: "pinory-browser", pluginPath, agentDir }, project);
const connection = await createMcpConnection({ transport: "stdio", command: process.execPath, args: [join(pluginPath, "mcp/server.mjs")], cwd: pluginPath, protocolVersion: "2026-07-28" }, undefined,
  { projectDir: project, extensionId: "pinory-browser", extensionKind: "app", agentDir, authorize });
try {
  await connection.connect();
  assert.ok((await connection.listTools()).some(tool => tool.name === "browser_environment"));
  const environment = await connection.callTool({ name: "browser_environment", arguments: {} });
  assert.notEqual(environment.isError, true, JSON.stringify(environment));
  assert.equal((environment.structuredContent as { platform: string }).platform, "linux");
  checks.push("Actual browser MCP connects from its installed cwd and browser_environment({}) succeeds");
} finally { await connection.close(); clearSecurityRuntime(); }
console.log(JSON.stringify({ passed: true, checks, platform: process.platform, node: process.version, modelRequests: 0 }, null, 2));
