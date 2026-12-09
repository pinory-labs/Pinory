import { flushSecurityAuditLogs } from "../../app/core/security/audit.ts";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { isolatedEnvironment } from "../verification/context.mjs";
import { replaceFileAtomic, fileVersion } from "../../resources/extension-runtime/server-files.ts";
import { appOpensFile, fileAssociationType } from "../../app/shared/file-associations.ts";
const root = mkdtempSync(join(tmpdir(), "pinory-document-tests-"));
Object.assign(process.env, isolatedEnvironment(root));
const { readFileAssociations, updateFileAssociations } = await import("../../app/core/apps/file-associations.ts");
const { appProjectFiles } = await import("../../app/core/apps/platform-files.ts");
const { discoverApps } = await import("../../app/core/apps/registry.ts");
const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
const { clearSecurityRuntime } = await import("../../app/core/security/runtime.ts");
const { createExtensionAuthorizer } = await import("../../app/core/extension-authorization.ts");
const { createFileAccess, searchFilesAuthorized } = await import("../../resources/apps/pinory-files/runtime/file-access.ts");
const { readFilePreview, saveProjectTextFile } = await import("../../resources/apps/pinory-files/runtime/file-api.ts");
const { agentDir } = await import("../../app/core/paths.ts");
const { createExtensionHostApi }=await import("../../app/core/extension-host-api.ts");
const { workspaceAccess } = await import("../../app/core/workspace-access.ts");
const { workspaceFiles } = await import("../../app/core/workspace-files.ts");
const { addProject } = await import("../../app/core/project-store.ts");
const { setSourcePermission } = await import("../../app/core/security/permission-settings.ts");
after(async () => { clearSecurityRuntime(); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const project = mkdtempSync(join(root, "project-")), appDir = join(project, ".pi/apps/document-test");
  mkdirSync(appDir, { recursive: true }); writeFileSync(join(appDir, "ui.html"), "<html></html>");
  writeFileSync(join(appDir, "app.json"), JSON.stringify({ id: "document-test", name: "Document test", apps: [{ id: "view", label: "Document test", connection: "page", entry: "ui.html", instanceScope: "project", acceptsFiles: true, fileOpenMode: "reference", fileTypes: [".md", ".txt"] }] }));
  writeFileSync(join(project, ".pi/settings.json"), JSON.stringify({ apps: { entries: { "document-test": { enabled: true } } } }));
  writeProjectRuntimeSettings(project, { approvalMode: "trusted", executionMode: "project-isolated" });
  const registered = addProject(project);
  const definition = discoverApps(project).find(app => app.packageId === "document-test")!;
  assert.ok(definition);
  return { project, definition, projectId: registered.id };
}
test("associations persist patches without replacing other settings and format declarations do not imply access", () => {
  const project = mkdtempSync(join(root, "file-associations-"));
  mkdirSync(join(project, ".pi"));
  const settings = join(project, ".pi", "settings.json");
  writeFileSync(settings, JSON.stringify({ unrelated: { keep: 1 } }));
  updateFileAssociations(project, { ".md": "document-test:view" });
  updateFileAssociations(project, { ".txt": "another:view" });
  assert.deepEqual(readFileAssociations(project), { ".md": "document-test:view", ".txt": "another:view" });
  updateFileAssociations(project, { ".md": null });
  assert.deepEqual(readFileAssociations(project), { ".txt": "another:view" });
  assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")).unrelated, { keep: 1 });
  assert.throws(() => updateFileAssociations(project, JSON.parse('{"__proto__":"x:y"}')));
  assert.equal(fileAssociationType({ name: "Readme.MD", mimeType: "text/plain", type: "file" }), ".md");
  assert.equal(appOpensFile({ fileOpenMode: "copy", fileTypes: [".md"] }, { name: "a.md", mimeType: "text/plain", type: "file" }), false);
  assert.equal(appOpensFile({ fileOpenMode: "reference", fileTypes: ["image/*"] }, { name: "a.png", mimeType: "image/png", type: "file" }), true);
  assert.equal(appOpensFile({ fileOpenMode: "reference", fileTypes: ["name:readme.md"] }, { name: "README.md", mimeType: "text/plain", type: "file" }), true);
  assert.equal(appOpensFile({ fileOpenMode: "reference", fileTypes: ["name:readme.md"] }, { name: "other.md", mimeType: "text/plain", type: "file" }), false);
  assert.equal(fileAssociationType({ name: "backup.TAR.GZ", mimeType: "application/gzip", type: "file" }, [".gz", ".tar.gz"]), ".tar.gz");
  assert.equal(fileAssociationType({ name: "backup.gz", mimeType: "application/gzip", type: "file" }, [".tar.gz"]), ".gz");
});
test("third-party and built-in Apps obey project scope; unrestricted allows the same original outside the project", async () => {
  const { project, definition } = fixture();
  const outside = join(root, "original.md"); writeFileSync(outside, "original");
  const builtin = discoverApps(project).find(app => app.key === "pinory-files:files")!;
  for (const app of [definition, builtin]) await assert.rejects(appProjectFiles({ projectDir: project, definition: app, action: "read", path: outside }), /超出|权限|denied|根目录|当前项目/i);
  const projectFiles = await appProjectFiles({ projectDir: project, definition, action: "list" }) as { entries: Array<{ name: string }> };
  assert.equal(projectFiles.entries.some(entry => entry.name === ".pi"), false);
  writeProjectRuntimeSettings(project, { executionMode: "host-unrestricted" });
  const followingFiles = await appProjectFiles({ projectDir: project, definition, action: "list" }) as { entries: Array<{ name: string }> };
  assert.equal(followingFiles.entries.some(entry => entry.name === ".pi"), false);
  setSourcePermission(project, { kind: "app", id: definition.packageId }, "project-config", "allow");
  const grantedFiles = await appProjectFiles({ projectDir: project, definition, action: "list" }) as { entries: Array<{ name: string }> };
  assert.equal(grantedFiles.entries.some(entry => entry.name === ".pi"), true);
  const opened = await appProjectFiles({ projectDir: project, definition, action: "read", path: outside });
  assert.ok("file" in opened && opened.file);
  assert.equal(opened.file.mimeType, "text/markdown");
  const saved = await appProjectFiles({ projectDir: project, definition, action: "save", path: outside, contentBase64: Buffer.from("changed original").toString("base64"), expectedVersion: opened.file.version });
  assert.ok("status" in saved && saved.status === "saved"); assert.equal(readFileSync(outside, "utf8"), "changed original");
  await assert.rejects(appProjectFiles({ projectDir: project, definition, action: "save", path: outside, contentBase64: "YWJj", expectedVersion: opened.file.version }), /已被修改/);
  assert.equal(readFileSync(outside, "utf8"), "changed original");
  assert.equal(readdirSync(project).includes("Attachments"), false);
  writeProjectRuntimeSettings(project, { executionMode: "project-isolated" });
  await assert.rejects(appProjectFiles({ projectDir: project, definition, action: "save", path: outside, contentBase64: "YWJj", expectedVersion: "version" in saved ? saved.version : undefined }), /超出|权限|denied|根目录|当前项目/i);
});
test("atomic saves reject stale versions and exclusive creation leaves both original and staged files intact on failure", () => {
  const file = join(root, "atomic.txt"), original = Buffer.from("first"); writeFileSync(file, original);
  const old = fileVersion(original); writeFileSync(file, "external edit");
  assert.throws(() => replaceFileAtomic(file, Buffer.from("lost update"), old), /已被修改/);
  assert.equal(readFileSync(file, "utf8"), "external edit");
  assert.throws(() => replaceFileAtomic(file, Buffer.from("overwrite")), /已存在/);
  assert.equal(readdirSync(root).some(name => name.endsWith(".partial")), false);
  let checks = 0;
  const current = fileVersion(Buffer.from("external edit"));
  assert.throws(() => replaceFileAtomic(file, Buffer.from("staged replacement"), current, path => {
    if (++checks === 2) writeFileSync(path, "changed while staging");
    return fileVersion(readFileSync(path));
  }), /已被修改/);
  assert.equal(checks, 2); assert.equal(readFileSync(file, "utf8"), "changed while staging");
  assert.equal(readdirSync(root).some(name => name.endsWith(".partial")), false);
});
test("Files HTTP/MCP access adapter uses the host App identity and checks outside paths; text saves require a revision", async () => {
  const { project, definition } = fixture();
  const outside = join(root, "access.md"); writeFileSync(outside, "outside");
  const authorize = createExtensionAuthorizer({ cwd: project, agentDir, extensionId: definition.packageId, extensionKind: "app" });
  const access = createFileAccess(project, async request => { await authorize({ ...request, projectDir: project }); });
  await assert.rejects(access(outside), /超出|权限|denied|根目录/i);
  writeProjectRuntimeSettings(project, { executionMode: "host-unrestricted" });
  await access(outside, true);
  const preview = await readFilePreview(project, outside) as { revision: string };
  const files=createExtensionHostApi({cwd:project,extensionId:definition.packageId,extensionKind:"app"}).files;
  await assert.rejects(saveProjectTextFile(project, outside, "bad",undefined,files), /版本/);
  await saveProjectTextFile(project, outside, "saved", preview.revision,files);
  await assert.rejects(saveProjectTextFile(project, outside, "stale", preview.revision,files), /已被修改/);
  assert.equal(readFileSync(outside, "utf8"), "saved");
  mkdirSync(join(project, "private")); writeFileSync(join(project, "private/secret.md"), "secret");
  writeFileSync(join(project, "public.md"), "public");
  const results = await searchFilesAuthorized(project, ".md", {}, async path => { if (path === "private") throw new Error("denied"); });
  assert.deepEqual(results.entries.map(file => file.path), ["public.md"]);
});

test("Files locations include only shared roots granted to this project and reflect read or edit access", async () => {
  const { project, definition, projectId } = fixture();
  const shared = join(root, "shared-documents"); mkdirSync(shared, { recursive: true });
  writeFileSync(join(shared, "quote.md"), "shared quote");
  const identity = { source: "app" as const, extensionId: definition.packageId, extensionKind: "app" as const,
    extensionAgentDir: agentDir, extensionInstallationScope: "project" as const, chain: [{ kind: "app" as const, id: definition.packageId }] };
  const authorize = async () => {};
  const listLocations = async () => (await workspaceFiles(project, { action: "locations" }, authorize, identity) as {
    locations: Array<{ id: string; name: string; access: string }>;
  }).locations;
  const resource = await workspaceAccess.save(project, { name: "Shared quotes", path: shared,
    participants: [{ projectId, projectPath: project, access: "read" }] });

  let locations = await listLocations();
  let location = locations.find(item => item.id === resource.id);
  assert.ok(location); assert.equal(location.name, "Shared quotes"); assert.equal(location.access, "read");

  const editable = await workspaceAccess.save(project, { ...resource,
    participants: [{ projectId, projectPath: project, access: "edit" }] });
  locations = await listLocations();
  location = locations.find(item => item.id === editable.id);
  assert.ok(location); assert.equal(location.name, "Shared quotes"); assert.equal(location.access, "edit");

  await workspaceAccess.remove(project, editable.id, editable.revision);
  assert.equal((await listLocations()).some(location => location.id === editable.id), false);
});
