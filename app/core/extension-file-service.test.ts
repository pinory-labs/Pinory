import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFilePaths } from "../../resources/extension-runtime/file-paths.ts";
import { createSharedFileReference } from "../../resources/extension-runtime/file-references.mjs";
import { addProject, deleteProject } from "./project-store.ts";
import { closeAgentStates } from "./agent-state.ts";
import { workspaceAccess } from "./workspace-access.ts";
import { controlPlane } from "./control-plane/index.ts";
import { resolveBoundExtensionPaths, resolveHostExtensionPaths, type ExtensionFileBinding } from "./extension-file-service.ts";
import type { AuthorizedExecution } from "./security/runner.ts";

test("bound native shares preserve read-only access, revocation and revision checks during mount", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bound-files-"));
  const paths = [join(root, "owner"), join(root, "reader")]; paths.forEach(path => mkdirSync(path));
  const projects = paths.map(path => addProject(path));
  writeFileSync(join(paths[0], "report.txt"), "business");
  let retired = 0, revoked = false, mounts = 0;
  const grants: string[] = [];
  try {
    const share = await workspaceAccess.save(paths[0], { name: "report", path: join(paths[0], "report.txt"), participants: projects.map(project => ({ projectId: project.id, projectPath: project.path, access: "read" })) });
    await workspaceAccess.respond(paths[1], share.id, share.revision, "accepted");
    const ref = createSharedFileReference(share.id, "");
    const binding: ExtensionFileBinding = {
      projectDir: paths[1], extensionId: "ordinary", extensionKind: "app", filesystem: "mapped",
      filePaths: createFilePaths({ projectDir: paths[1], executionProjectDir: "/workspace", mounts: [] }),
      hostPath: path => path, connectionOptions: { projectDir: paths[1], signal: new AbortController().signal,
        authorize: async request => { grants.push(request.capability); return {} as AuthorizedExecution; }, bindGrant() {} },
      nativeSources: { reference: () => undefined, mount: async source => { mounts++; assert.equal(source.access, "read"); return "/native/report.txt"; } },
      bindNativeGrants() {}, revoked: () => revoked, retire: () => { retired++; }
    };
    assert.deepEqual(await resolveBoundExtensionPaths(binding, { direction: "native", paths: [ref] }), { paths: ["/native/report.txt"] });
    assert.deepEqual(grants, ["file-read"]);
    revoked = true;
    await assert.rejects(resolveBoundExtensionPaths(binding, { direction: "native", paths: [ref] }), /revoked/);
    assert.equal(mounts, 1);
    revoked = false;
    binding.nativeSources!.mount = async () => {
      controlPlane().shares.mutate(paths[0], share.id, resource => ({ ...resource!, revision: resource!.revision + 1 }));
      return "/native/report.txt";
    };
    await assert.rejects(resolveBoundExtensionPaths(binding, { direction: "native", paths: [ref] }), /changed during connection/);
    assert.equal(retired, 1);
    await workspaceAccess.respond(paths[1], share.id, controlPlane().shares.find(share.id)!.resource.revision, "declined");
    await assert.rejects(resolveBoundExtensionPaths(binding, { direction: "native", paths: [ref] }), /无权访问/);
  } finally {
    closeAgentStates(); projects.forEach(project => deleteProject(project.id, "keepData"));
    rmSync(root, { recursive: true, force: true });
  }
});

test("direct host callers cannot invent an isolated native view and malformed requests fail before I/O", async () => {
  const binding = { projectDir: process.cwd(), extensionId: "ordinary", extensionKind: "app" as const,
    filePaths: () => createFilePaths({ projectDir: process.cwd(), executionProjectDir: process.cwd(), mounts: [] }), hostFilesystem: false,
    authorize: async () => { throw new Error("unexpected authorization"); } };
  await assert.rejects(resolveHostExtensionPaths(binding, { direction: "native", paths: [createSharedFileReference("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "")] }), { code: "SOURCE_UNSUPPORTED" });
  await assert.rejects(resolveHostExtensionPaths(binding, { direction: "native", paths: [4] } as never), /Invalid extension file path request/);
});
