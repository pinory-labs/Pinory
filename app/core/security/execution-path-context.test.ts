import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { ExecutionPathContext } from "./execution-path-context.ts";
import { agentDir, resourcePromptsDir } from "../paths.ts";

test("mapped project tools share one Linux execution path view", () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-path-context-"));
  try {
    const paths = new ExecutionPathContext(project, { isolated: true, filesystem: "mapped", resources: [] });
    const file = resolve(project, "draft.txt");
    assert.equal(paths.projectRoot, "/workspace");
    assert.equal(paths.executionPath(project), "/workspace");
    assert.equal(paths.executionPath(file), "/workspace/draft.txt");
    const other = resolve(project, "..", "unmounted-share");
    assert.deepEqual(paths.fileWorkerRoots([other, project]), ["/workspace"]);
    assert.deepEqual(paths.fileWorkerRoots([other]), []);
    assert.throws(() => paths.executionPath(other));
    assert.equal(paths.hostPath("/workspace/draft.txt"), file);
    assert.equal(paths.displayPath(file), "draft.txt");
    assert.equal(paths.displayPath(join(project, ".pi", "AGENTS.md")), ".pi/AGENTS.md");
    assert.equal(paths.toolPathToHost("./reports/result.csv"), paths.toolPathToHost("reports/result.csv"));
    assert.deepEqual(paths.resource("./reports/result.csv", "project-a"), { scope: "project", projectId: "project-a", path: "reports/result.csv" });
    assert.deepEqual(paths.resource("/etc/os-release", "project-a"), { scope: "native", path: "/etc/os-release" });
    assert.deepEqual(paths.resource("/workspace/reports/../result.csv", "project-a"), { scope: "project", projectId: "project-a", path: "result.csv" });
    const share = "pinory-share://9b1e68c6-4ac1-46bf-ae44-e9e2fcaa6341/result.csv";
    assert.deepEqual(paths.resource(share, "project-a"), { scope: "reference", reference: share });
    assert.equal(paths.settingsPath(join(project, ".pi", "AGENTS.md")), ".pi/AGENTS.md");
    assert.equal(paths.settingsPath(resolve(project, "reports", "result.csv")), "reports/result.csv");
    assert.equal(paths.settingsPath(project), ".");
    assert.equal(paths.settingsPath(join(agentDir, "AGENTS.md")), "全局/AGENTS.md");
    assert.equal(paths.settingsPath(join(resourcePromptsDir, "SYSTEM.md")), "系统内置/prompts/SYSTEM.md");
    const local = new ExecutionPathContext(project, { isolated: false, resources: [] });
    assert.equal(local.settingsPath(join(project, ".pi", "AGENTS.md")), ".pi/AGENTS.md");
    assert.equal(local.executionPath(file), file, "A display label must not change the path used to execute");
    const sibling = project + "-other";
    assert.notEqual(local.settingsPath(join(sibling, "file.txt")), "file.txt", "A similarly named sibling is outside the project");
    assert.equal(paths.displayPath(join(agentDir, "AGENTS.md")), "/pinory/global-agent/AGENTS.md");
    assert.equal(paths.displayPath(join(resourcePromptsDir, "SYSTEM.md")), "/pinory/resources/prompts/SYSTEM.md");
    assert.throws(() => paths.executionPath(resolve(project, "..", "outside.txt")), /not covered by an execution mount/i);
  } finally { rmSync(project, { recursive: true, force: true }); }
});
