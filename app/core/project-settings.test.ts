import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tmpdir } from "node:os";
import { isApprovalTimeoutMs, MAX_APPROVAL_TIMEOUT_MS, MIN_APPROVAL_TIMEOUT_MS, readProjectRuntimeSettings, writeProjectRuntimeSettings } from "./project-settings.ts";

test("project approval timeout defaults to one minute and persists per project", t => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-project-settings-"));
  t.after(() => rmSync(projectDir, { recursive: true, force: true }));

  assert.equal(readProjectRuntimeSettings(projectDir).approvalTimeoutMs, 60_000);
  const saved = writeProjectRuntimeSettings(projectDir, { approvalTimeoutMs: 120_000 });
  assert.equal(saved.approvalTimeoutMs, 120_000);
  assert.equal(readProjectRuntimeSettings(projectDir).approvalTimeoutMs, 120_000);
  assert.equal(JSON.parse(readFileSync(join(projectDir, ".pi", "settings.json"), "utf8")).pinory.approvalTimeoutMs, 120_000);
  writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ pinory: { approvalTimeoutMs: 120_000, unrelatedSetting: true } }));
  writeProjectRuntimeSettings(projectDir, { approvalMode: "manual" });
  assert.equal(JSON.parse(readFileSync(join(projectDir, ".pi", "settings.json"), "utf8")).pinory.unrelatedSetting, true);
});

test("execution mode is host-owned and project settings cannot override it", () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-project-authority-"));
  try {
    mkdirSync(join(project, ".pi"));
    writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ pinory: { executionMode: "host-unrestricted", approvalMode: "manual" } }));
    assert.equal(readProjectRuntimeSettings(project).executionMode, "project-isolated");
    assert.equal(readProjectRuntimeSettings(project).approvalMode, "manual");
    assert.equal(writeProjectRuntimeSettings(project, { executionMode: "host-unrestricted" }).executionMode, "host-unrestricted");
    assert.equal(writeProjectRuntimeSettings(project, { executionMode: "project-isolated" }).executionMode, "project-isolated");
    assert.throws(() => writeProjectRuntimeSettings(project, { executionMode: "invalid" as never }), /执行模式/);
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test("project approval timeout rejects values outside the supported range", t => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-project-settings-invalid-"));
  t.after(() => rmSync(projectDir, { recursive: true, force: true }));
  assert.equal(isApprovalTimeoutMs(MIN_APPROVAL_TIMEOUT_MS), true);
  assert.equal(isApprovalTimeoutMs(MAX_APPROVAL_TIMEOUT_MS), true);
  assert.equal(isApprovalTimeoutMs(MIN_APPROVAL_TIMEOUT_MS - 1), false);
  assert.equal(isApprovalTimeoutMs(MAX_APPROVAL_TIMEOUT_MS + 1), false);
  assert.equal(isApprovalTimeoutMs(60_000.5), false);
  assert.equal(writeProjectRuntimeSettings(projectDir, { approvalTimeoutMs: 1 }).approvalTimeoutMs, 60_000);
  assert.equal(readProjectRuntimeSettings(projectDir).approvalTimeoutMs, 60_000);
});
