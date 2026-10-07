import assert from "node:assert/strict";
import { test } from "node:test";
import { effectScope, ref } from "vue";
import { useAppWorkspace } from "./app-workspace.ts";
import type { AppConnection, AppDefinition } from "./types.ts";

test("late App opens release their connection after project switches and scope disposal", async (t) => {
  const app = { key: "fixture:editor", enabled: true, available: true, renderer: "iframe" } as unknown as AppDefinition;
  const pending: Array<(value: Response) => void> = [], closed: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith("/open")) return new Promise<Response>(resolve => pending.push(resolve));
    if (String(url).endsWith("/close")) closed.push((init?.headers as Record<string, string>)["x-pinory-app-connection"]!);
    return Response.json({ apps: [app] });
  });
  const projectId = ref("one"), scope = effectScope();
  const workspace = scope.run(() => useAppWorkspace({ projectId, onActivate() {}, onEmpty() {} }))!;
  const opening = workspace.openApp(app), duplicate = workspace.openApp(app);
  assert.equal(pending.length, 1);
  projectId.value = "two";
  pending.shift()!(Response.json({ token: "old", definition: app } as AppConnection));
  await Promise.all([opening, duplicate]);
  assert.deepEqual(closed, ["old"]);
  assert.equal(workspace.appTabs.value.length, 0);
  const afterSwitch = workspace.openApp(app);
  scope.stop();
  pending.shift()!(Response.json({ token: "disposed", definition: app } as AppConnection));
  await afterSwitch;
  assert.deepEqual(closed, ["old", "disposed"]);
  assert.equal(workspace.appTabs.value.length, 0);
});
