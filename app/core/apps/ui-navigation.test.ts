import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { addProject, deleteProject } from "../project-store.ts";
import { defaultProjectAgentId, inProjectAgent, updateProjectAgent } from "../project-agents.ts";
import { withRequestIdentity, type RequestIdentity } from "../request-identity.ts";
import { withSecurityContext } from "../security/context.ts";
import { openAppConnection, closeAppConnection } from "./service.ts";
import { appUiScope, appUiCatalog, appUiNavigation, withAppUiOrigin, openAgentAppUi, closeAgentAppUi, requestAgentAppView, acknowledgeAppUi } from "./ui-navigation.ts";

test("Agent App navigation respects package selection and authenticated foreground authority", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-ui-authority-")), project = addProject(root);
  const installation = join(root, ".pi", "apps", "fixture");
  mkdirSync(installation, { recursive: true });
  writeFileSync(join(installation, "app.json"), JSON.stringify({ id: "fixture", name: "UI fixture", apps: [
    { id: "main", label: "Fixture", connection: "page", entry: "index.html", instanceScope: "project" }
  ] }));
  writeFileSync(join(installation, "index.html"), "<!doctype html><title>Fixture</title>");
  const agentId = defaultProjectAgentId(root);
  const identity: RequestIdentity = { instanceId: "host", userId: "owner", provider: "local-owner", username: "fixture", ownerSessionId: "login" };
  try {
    await withRequestIdentity(identity, () => inProjectAgent(root, agentId, async () => {
      assert.equal(appUiScope("chat", "short"), undefined);
      const scope = appUiScope("chat", "window-1234567890")!;
      assert.equal(scope.projectId, project.id);
      updateProjectAgent(root, agentId, { extensions: { mode: "select", extensionIds: [] } });
      assert.deepEqual(appUiCatalog(root), []);
      const run = (operation: () => Promise<unknown>, extra = {}) => withSecurityContext({ projectDir: root, sessionId: "chat", ...extra }, operation);
      await assert.rejects(run(() => openAgentAppUi(root, "fixture", "main")), /没有前台界面来源/);
      await assert.rejects(run(() => closeAgentAppUi(root, "fixture", "main")), /没有前台界面来源/);
      for (const action of ["status", "reload"] as const)
        await assert.rejects(run(() => requestAgentAppView(root, "fixture", "main", action)), /没有前台界面来源/);
      await withAppUiOrigin(scope, async () => {
        await assert.rejects(run(() => openAgentAppUi(root, "fixture", "main")), /未启用/);
        await assert.rejects(run(() => closeAgentAppUi(root, "fixture", "main")), /未启用/);
        for (const action of ["status", "reload"] as const)
          await assert.rejects(run(() => requestAgentAppView(root, "fixture", "main", action)), /未启用/);
        updateProjectAgent(root, agentId, { extensions: { mode: "select", extensionIds: ["app:fixture"] } });
        assert.deepEqual(appUiCatalog(root).map(app => `${app.packageId}:${app.viewId}`), ["fixture:main"]);
        await assert.rejects(run(() => openAgentAppUi(root, "fixture", "main"), { background: true }), /没有前台界面来源/);
        await assert.rejects(run(() => closeAgentAppUi(root, "fixture", "main"), { background: true }), /没有前台界面来源/);
        await assert.rejects(run(() => closeAgentAppUi(root, "fixture", "main"), { sessionId: "other" }), /没有前台界面来源/);
        await assert.rejects(withRequestIdentity({ ...identity, ownerSessionId: "other-login" }, () => run(() => closeAgentAppUi(root, "fixture", "main"))), /没有前台界面来源/);
        await assert.rejects(run(() => openAgentAppUi(root, "fixture", "main"), { sessionId: "other" }), /没有前台界面来源/);
        await assert.rejects(withRequestIdentity({ ...identity, ownerSessionId: "other-login" }, () => run(() => openAgentAppUi(root, "fixture", "main"))), /没有前台界面来源/);
        await assert.rejects(run(() => openAgentAppUi(root, "fixture", "main", { text: "x".repeat(8192) })), /8 KiB/);
        const connection = openAppConnection(root, project.id, "fixture:main");
        const stop = appUiNavigation.register(scope, event => {
          if (event.type === "app_ui_open") acknowledgeAppUi(scope, { requestId: event.requestId, instanceId: connection.instanceId });
          if (event.type === "app_ui_close") acknowledgeAppUi(scope, { requestId: event.requestId, status: "already_closed" });
        });
        try {
          assert.equal((await run(() => openAgentAppUi(root, "fixture", "main")) as { status: string }).status, "ready");
          assert.equal((await run(() => closeAgentAppUi(root, "fixture", "main")) as { status: string }).status, "already_closed");
          // Closing never resolves or launches an App that is no longer installed.
          assert.equal((await run(() => closeAgentAppUi(root, "fixture", "removed")) as { status: string }).status, "already_closed");
        }
        finally { stop(); closeAppConnection(connection.token); }
      });
    }));
  } finally { deleteProject(project.id, "keepData"); rmSync(root, { recursive: true, force: true }); }
});
