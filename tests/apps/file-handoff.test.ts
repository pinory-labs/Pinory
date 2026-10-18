import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { consumeFileHandoff, createFileHandoff, fileHandoffMaxBytes, fileHandoffTargets, openFileHandoff, releaseFileHandoff } from "../../app/core/apps/file-handoffs.ts";
import { readAppDeclarations } from "../../app/core/apps/manifest.ts";
import { discoverApps } from "../../app/core/apps/registry.ts";
import { writeProjectRuntimeSettings } from "../../app/core/project-settings.ts";

type View = { id: string; directoryAccess: "data" | "project" | "unrestricted"; acceptsFiles?: boolean };

function fixture() {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-file-handoff-"));
  const packageId = `handoff-fixture-${Math.random().toString(36).slice(2, 10)}`;
  const packageDir = join(projectDir, ".pi", "apps", packageId);
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(join(packageDir, "ui.html"), "<html></html>");
  const views: View[] = [
    { id: "source-project", directoryAccess: "project", acceptsFiles: true },
    { id: "source-wide", directoryAccess: "unrestricted" },
    { id: "target-project", directoryAccess: "project", acceptsFiles: true },
    { id: "target-wide", directoryAccess: "unrestricted", acceptsFiles: true },
    { id: "target-data", directoryAccess: "data", acceptsFiles: true },
    { id: "target-image", directoryAccess: "unrestricted", acceptsFiles: true },
    { id: "target-generic", directoryAccess: "unrestricted" }
  ];
  writeFileSync(join(packageDir, "app.json"), JSON.stringify({
    id: packageId,
    name: "File handoff test fixture",
    directoryAccess: "unrestricted",
    apps: views.map(view => ({ id: view.id, label: view.id, entry: "ui.html", server: "main",
      resourceUri: `ui://${packageId}/${view.id}.html`, instanceScope: "project", directoryAccess: view.directoryAccess,
      acceptsFiles: view.acceptsFiles,
    })),
    mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://127.0.0.1:1/mcp" } } }
  }));
  const settingsDir = join(projectDir, ".pi");
  writeFileSync(join(settingsDir, "settings.json"), JSON.stringify({ apps: { entries: { [packageId]: { enabled: true } } } }));
  const apps = discoverApps(projectDir);
  const get = (id: string) => {
    const app = apps.find(item => item.key === `${packageId}:${id}`);
    assert.ok(app, `fixture App ${id} is discovered`);
    return app;
  };
  return { projectDir, packageId, views, get, cleanup: () => rmSync(projectDir, { recursive: true, force: true }) };
}

test("only enabled Apps that declare file receiving are offered, regardless of directory scope", () => {
  const state = fixture();
  try {
    const targets = fileHandoffTargets({ projectDir: state.projectDir, source: state.get("source-project"),
      origin: "project" });
    const fixtureTargets = targets.map(target => target.key).filter(key => key.startsWith(`${state.packageId}:`)).sort();
    assert.deepEqual(fixtureTargets, [
      `${state.packageId}:target-data`, `${state.packageId}:target-image`, `${state.packageId}:target-project`, `${state.packageId}:target-wide`
    ].sort());
    assert.ok(targets.some(target => target.key === "pinory-files:files"), "the built-in Files App declares file receiving");
    assert.equal(targets.some(target => target.key === `${state.packageId}:target-generic`), false, "Apps without a receiver are not shown");
    assert.equal(targets.some(target => target.key === `${state.packageId}:source-project`), false, "the source App is not offered as its own target");
    assert.ok(fileHandoffTargets({ projectDir: state.projectDir, source: state.get("target-data"),
      origin: "outside" }).length > 0);
  } finally { state.cleanup(); }
});

test("App file receiving declaration must be boolean", () => {
  assert.throws(() => readAppDeclarations([{
    id: "notes", label: "Notes", entry: "ui.html", server: "main", resourceUri: "ui://notes/main.html",
    instanceScope: "project", acceptsFiles: "yes"
  }]), /acceptsFiles must be a boolean/);
});

test("browser file bytes may be forwarded by data-only Apps without project outside-path permission", () => {
  const state = fixture();
  try {
    writeProjectRuntimeSettings(state.projectDir, { directoryRestriction: "project", executionProfile: "isolated-strict" });
    const source = state.get("target-data"), target = state.get("source-project");
    const created = createFileHandoff({ projectDir: state.projectDir, source, sourceInstanceId: "s", targetKey: target.key,
      origin: "outside", name: "picked.txt", contentBase64: Buffer.from("user bytes").toString("base64") });
    assert.equal(Buffer.from(consumeFileHandoff(created.id, target, state.projectDir).contentBase64, "base64").toString(), "user bytes");
    releaseFileHandoff(created.id, "s", state.projectDir);
    assert.throws(() => createFileHandoff({ projectDir: state.projectDir, source, sourceInstanceId: "s", targetKey: target.key,
      origin: "project", path: "secret.txt", name: "secret.txt" }), /权限/);
  } finally { state.cleanup(); }
});

test("project file handoff validates source, target and project, then releases contents after acknowledgment", () => {
  const state = fixture();
  try {
    writeFileSync(join(state.projectDir, "report.txt"), "project contents");
    const source = state.get("source-project"), target = state.get("target-project");
    const created = createFileHandoff({ projectDir: state.projectDir, source, sourceInstanceId: "source-instance",
      targetKey: target.key, origin: "project", path: "report.txt", name: "report.txt", mimeType: "text/plain" });
    assert.equal(JSON.stringify(created).includes(state.projectDir), false);
    assert.throws(() => openFileHandoff(created.id, "other-instance", state.projectDir), /unavailable/i);
    assert.deepEqual(openFileHandoff(created.id, "source-instance", state.projectDir), { targetKey: target.key, handoffId: created.id });
    assert.throws(() => consumeFileHandoff(created.id, state.get("target-wide"), state.projectDir), /unavailable|permission/i);
    assert.throws(() => consumeFileHandoff(created.id, target, join(state.projectDir, "other-project")), /unavailable|permission/i);

    const content = consumeFileHandoff(created.id, target, state.projectDir);
    assert.deepEqual({ name: content.name, mimeType: content.mimeType, size: content.size, bytes: Buffer.from(content.contentBase64, "base64").toString() },
      { name: "report.txt", mimeType: "text/plain", size: 16, bytes: "project contents" });
    assert.equal("path" in content, false);
    assert.deepEqual(consumeFileHandoff(created.id, target, state.projectDir), content, "read may retry before acknowledgment");
    assert.throws(() => releaseFileHandoff(created.id, "another", state.projectDir), /unavailable/i);
    releaseFileHandoff(created.id, "source-instance", state.projectDir);
    assert.throws(() => consumeFileHandoff(created.id, target, state.projectDir), /expired/i);
  } finally { state.cleanup(); }
});

test("zero-byte files can be handed off as valid files", () => {
  const state = fixture();
  try {
    writeFileSync(join(state.projectDir, "empty.txt"), "");
    const created = createFileHandoff({ projectDir: state.projectDir, source: state.get("source-project"),
      sourceInstanceId: "source-instance", targetKey: state.get("target-project").key, origin: "project",
      path: "empty.txt", name: "empty.txt", mimeType: "text/plain" });
    const received = consumeFileHandoff(created.id, state.get("target-project"), state.projectDir);
    assert.equal(created.size, 0);
    assert.equal(received.size, 0);
    assert.equal(received.contentBase64, "");
  } finally { state.cleanup(); }
});

test("15 MB files survive validation and malformed or oversized bytes are rejected", () => {
  const state = fixture();
  try {
    const options = { projectDir: state.projectDir, source: state.get("source-project"), sourceInstanceId: "s",
      targetKey: state.get("target-data").key, origin: "outside" as const, name: "document.txt" };
    const contentBase64 = Buffer.alloc(fileHandoffMaxBytes, 42).toString("base64");
    const created = createFileHandoff({ ...options, contentBase64, mimeType: "TEXT/PLAIN; charset=utf-8" });
    assert.equal(created.size, fileHandoffMaxBytes);
    assert.equal(created.mimeType, "text/plain");
    assert.equal(consumeFileHandoff(created.id, state.get("target-data"), state.projectDir).contentBase64, contentBase64);
    releaseFileHandoff(created.id, "s", state.projectDir);
    for (const value of ["abc", "====", "YQ=!", "YQ==\n", "YR==", contentBase64 + "AAAA"]) {
      assert.throws(() => createFileHandoff({ ...options, contentBase64: value }), /contents|limit/i);
    }
    const inferred = createFileHandoff({ ...options, contentBase64: "YQ==" });
    assert.equal(inferred.mimeType, "text/plain");
    releaseFileHandoff(inferred.id, "s", state.projectDir);
    assert.throws(() => consumeFileHandoff(created.id, { ...state.get("target-data"), enabled: false }, state.projectDir), /expired|unavailable/i);
  } finally { state.cleanup(); }
});

test("project handoff refuses paths outside the project and outside payloads require explicit bytes", () => {
  const state = fixture();
  try {
    const source = state.get("source-project"), target = state.get("target-project");
    assert.throws(() => createFileHandoff({ projectDir: state.projectDir, source, sourceInstanceId: "source-instance",
      targetKey: target.key, origin: "project", path: "../outside.txt", name: "outside.txt", mimeType: "text/plain" }), /path/i);
    assert.throws(() => createFileHandoff({ projectDir: state.projectDir, source: state.get("source-wide"), sourceInstanceId: "source-instance",
      targetKey: state.get("target-wide").key, origin: "outside", name: "outside.txt", mimeType: "text/plain" }), /outside|permission/i);

    writeProjectRuntimeSettings(state.projectDir, { directoryRestriction: "unrestricted", executionProfile: "trusted-local" });
    const outside = createFileHandoff({ projectDir: state.projectDir, source: state.get("source-wide"), sourceInstanceId: "source-instance",
      targetKey: state.get("target-wide").key, origin: "outside", contentBase64: Buffer.from("picked bytes").toString("base64"),
      name: "outside.txt", mimeType: "text/plain" });
    const content = consumeFileHandoff(outside.id, state.get("target-wide"), state.projectDir);
    assert.equal(Buffer.from(content.contentBase64, "base64").toString(), "picked bytes");
    assert.equal("path" in content, false);
  } finally { state.cleanup(); }
});
