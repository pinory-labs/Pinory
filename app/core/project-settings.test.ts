import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ pinory: { approvalTimeoutMs: 120_000, compressOldToolResults: true } }));
  writeProjectRuntimeSettings(projectDir, { approvalMode: "manual" });
  assert.equal(JSON.parse(readFileSync(join(projectDir, ".pi", "settings.json"), "utf8")).pinory.compressOldToolResults, undefined);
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
