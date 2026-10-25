import assert from "node:assert/strict";
import test from "node:test";
import { usePromptSettings } from "./prompt-settings.ts";
import { promptKinds, type PromptSettingsFile } from "../../shared/prompt-settings.ts";

function files(): PromptSettingsFile[] {
  return (["builtin", "global", "project"] as const).flatMap(scope => promptKinds.map(kind => ({
    kind, scope, exists: scope === "builtin", path: `/${scope}/${kind}.md`, content: scope === "builtin" ? "system default" : "", revision: `${scope}:${kind}`
  })));
}
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

test("project and global drafts submit together without copying inherited content", async () => {
  const requests: Array<{ projectId: string; changes: unknown[] }> = [];
  const settings = usePromptSettings((async (_url, options) => {
    if (!options?.body) return response({ files: files() });
    const body = JSON.parse(String(options.body)); requests.push(body);
    return response({ files: files().map(file => ({ ...file, content: body.changes.find((change: PromptSettingsFile) => change.kind === file.kind && change.scope === file.scope)?.content ?? file.content })) });
  }) as typeof fetch);
  await settings.load("project-a");
  assert.equal(settings.dirty.value, false);
  const project = settings.state.files.find(file => file.kind === "agents" && file.scope === "project")!;
  const global = settings.state.files.find(file => file.kind === "agents" && file.scope === "global")!;
  assert.equal(project.content, ""); assert.equal(global.content, "");
  project.content = "project rules"; global.content = "common rules";
  assert.equal(settings.dirty.value, true);
  assert.equal(await settings.save("project-a"), true);
  assert.equal(requests[0]?.changes.length, 2);
  assert.equal(requests[0]?.projectId, "project-a");
  assert.equal(settings.dirty.value, false);
  assert.equal(await settings.save("project-a"), false);
  assert.equal(requests.length, 1);
});

test("failed saves retain drafts and switching projects discards stale responses", async () => {
  let resolveOld!: (response: Response) => void;
  const settings = usePromptSettings((async (url, options) => {
    if (options?.method === "PATCH") return response({ error: "规则文件已修改" }, 409);
    if (String(url).includes("old-project")) return new Promise<Response>(done => { resolveOld = done; });
    return response({ files: files() });
  }) as typeof fetch);
  const old = settings.load("old-project");
  await settings.load("current-project");
  settings.state.files.find(file => file.kind === "agents" && file.scope === "project")!.content = "keep draft";
  resolveOld(response({ files: [] })); await old;
  assert.equal(settings.state.projectId, "current-project");
  assert.equal(settings.state.files.length, 9);
  await assert.rejects(settings.save("current-project"), /已修改/);
  assert.equal(settings.dirty.value, true);
  assert.equal(settings.state.files.find(file => file.kind === "agents" && file.scope === "project")?.content, "keep draft");
  await assert.rejects(settings.save("wrong-project"), /读取/);
});
