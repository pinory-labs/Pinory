import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const root = mkdtempSync(join(tmpdir(), "pinory-uninstall-api-"));
process.env.PINORY_HOME = join(root, "home");
const project = join(root, "project"), other = join(root, "other");
for (const path of [process.env.PINORY_HOME, project, other]) mkdirSync(path);
const { handleResourceUninstallApi } = await import("../../app/server/resource-uninstall-api.ts");
const { setExtensionLifecycleCoordinator } = await import("../../app/core/extension-lifecycle-coordinator.ts");
const { invalidateAppConnections, openAppConnection, getAppConnection } = await import("../../app/core/apps/service.ts");
const { closeControlPlane } = await import("../../app/core/control-plane/index.ts");
after(() => { invalidateAppConnections(); closeControlPlane(); rmSync(root, { recursive: true, force: true }); });

test("uninstall HTTP contract supports all extension categories, data selection and lifecycle errors", async () => {
  let failRefresh = false, failUiRefresh = false;
  setExtensionLifecycleCoordinator({ stop: async item => {
    if (item.extensionKind === "app") invalidateAppConnections(item.extensionId, item.scope === "global" ? undefined : item.projectDir);
  }, refresh: async () => { if (failRefresh) throw new Error("runtime refresh failed"); }, restore: async () => {} });
  const projects = [{ path: project, name: "First" }, { path: other, name: "Second" }];
  const server = createServer((request, response) => { void handleResourceUninstallApi({ request, response,
    url: new URL(request.url!, "http://localhost"), findProject: id => id === "p" ? { path: project } : undefined, listProjects: () => projects,
    readBody: async req => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return JSON.parse(Buffer.concat(chunks).toString() || "{}"); },
    onChanged: async () => { if (failUiRefresh) throw new Error("UI refresh failed"); }
  }).then(handled => { if (!handled) { response.writeHead(404); response.end(); } }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (endpoint: string, body: unknown) => fetch(`${origin}/api/resources/${endpoint}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    for (const kind of ["app", "plugin", "skill"] as const) {
      const owner = kind === "skill" ? project : process.env.PINORY_HOME!;
      const targetPath = join(owner, ".pi", { app: "apps", plugin: "extensions", skill: "skills" }[kind], "fixture");
      mkdirSync(targetPath, { recursive: true });
      writeFileSync(join(targetPath, kind === "skill" ? "SKILL.md" : `${kind}.json`), kind === "skill" ? "---\nname: fixture\ndescription: Fixture\n---\n" : JSON.stringify({ id: "fixture", name: "Fixture", dataScopes: ["global", "project"],
        ...(kind === "app" ? { mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost/mcp" } } }, apps: [{ id: "main", label: "Fixture", entry: "ui.html", instanceScope: "project", server: "main", resourceUri: "ui://fixture/main.html" }] } : {}) }));
      if (kind === "app") writeFileSync(join(targetPath, "ui.html"), "<html></html>");
      const request = { projectId: "p", kind, ...(kind === "app" ? { packageId: "fixture" } : { targetPath }) };
      const dataPath = join(project, ".pi", "data", `${kind}.fixture`);
      mkdirSync(dataPath, { recursive: true }); writeFileSync(join(dataPath, "record"), "saved");
      const preview = await post("uninstall-plan", request); assert.equal(preview.status, 200);
      const { plan } = await preview.json();
      assert.equal(plan.kind, kind); assert.equal(plan.targetPath, targetPath); assert.equal(plan.dataDirectories[0].path, dataPath);
      const removeBody = { projectId: "p", kind, targetPath, resourceId: plan.resourceId, scope: plan.scope };
      assert.equal((await post("uninstall-plan", { ...request, kind: [kind] })).status, 400);
      assert.equal((await post("uninstall", { ...removeBody, scope: [plan.scope] })).status, 400);
      assert.equal((await post("uninstall", { ...removeBody, deleteDataPaths: [root] })).status, 400);
      assert.equal((await post("uninstall", { ...removeBody, deleteDataPaths: "all" })).status, 400);
      assert.ok(existsSync(targetPath)); assert.ok(existsSync(dataPath));
      const connection = kind === "app" ? openAppConnection(project, "p", "fixture:main") : undefined;
      if (kind === "plugin") {
        failRefresh = true;
        const failed = await post("uninstall", { ...removeBody, deleteDataPaths: [dataPath] });
        assert.equal(failed.status, 500);
        const failure = await failed.json();
        assert.equal(failure.error, "扩展卸载未能完成");
        assert.equal(failure.transaction.rolledBack, true);
        assert.equal(JSON.stringify(failure).includes("runtime refresh failed"), false);
        assert.equal("targetPath" in failure.transaction, false);
        assert.ok(failure.transaction.phases.every((phase: { name?: string; status?: string; error?: string }) => !("error" in phase)));
        assert.ok(existsSync(targetPath)); assert.ok(existsSync(dataPath)); failRefresh = false;
      }
      failUiRefresh = kind === "skill";
      const removed = await post("uninstall", { ...removeBody, ...(kind === "app" ? {} : { deleteDataPaths: [dataPath] }) });
      assert.equal(removed.status, 200);
      const result = await removed.json(); assert.equal(result.success, true);
      if (kind === "skill") {
        assert.equal(result.warning, "扩展已卸载，但列表刷新失败；请刷新工作台。");
        assert.equal(JSON.stringify(result).includes("UI refresh failed"), false);
      }
      assert.equal(existsSync(targetPath), false); assert.equal(existsSync(dataPath), kind === "app");
      if (connection) assert.throws(() => getAppConnection(connection.token));
    }
    assert.equal((await post("uninstall-plan", { projectId: "missing", kind: "plugin", targetPath: root })).status, 404);
    assert.equal((await post("uninstall-plan", { projectId: "p", kind: "app", packageId: "pinory-files" })).status, 400);
    const extensionRoot = join(project, ".pi", "extensions"), linkedTarget = join(extensionRoot, "linked");
    mkdirSync(extensionRoot, { recursive: true });
    symlinkSync(other, linkedTarget, process.platform === "win32" ? "junction" : "dir");
    const linked = await post("uninstall-plan", { projectId: "p", kind: "plugin", targetPath: linkedTarget });
    assert.equal(linked.status, 403);
    assert.equal((await linked.text()).includes(project), false);
    assert.equal((await fetch(origin + "/api/resources/uninstall")).status, 405);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
