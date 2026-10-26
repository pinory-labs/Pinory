import assert from "node:assert/strict";
import test from "node:test";
import { editPromptDraft, promptEditorContent, usePromptSettings } from "./prompt-settings.ts";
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
  editPromptDraft(settings.state.files, project, "project rules");
  editPromptDraft(settings.state.files, global, "common rules");
  assert.equal(settings.dirty.value, true);
  assert.equal(await settings.save("project-a"), true);
  assert.equal(requests[0]?.changes.length, 2);
  assert.equal(requests[0]?.projectId, "project-a");
  assert.equal(settings.dirty.value, false);
  assert.equal(await settings.save("project-a"), false);
  assert.equal(requests.length, 1);
});

test("viewing inherited rules and saving unchanged content never creates an override", async () => {
  let writes = 0;
  const settings = usePromptSettings((async (_url, options) => {
    if (options?.method === "PATCH") ++writes;
    return response({ files: files().map(file => file.scope === "global" && file.kind === "agents"
      ? { ...file, exists: true, content: "global rules" } : file) });
  }) as typeof fetch);
  await settings.load("project-a");
  const project = settings.state.files.find(file => file.kind === "agents" && file.scope === "project")!;
  assert.equal(promptEditorContent(settings.state.files, project), "global rules");
  assert.equal(project.content, "");
  assert.equal(await settings.save("project-a"), false);
  editPromptDraft(settings.state.files, project, "custom draft");
  assert.equal(settings.dirty.value, true);
  editPromptDraft(settings.state.files, project, "global rules");
  assert.equal(settings.dirty.value, false);
  assert.equal(project.content, "");
  editPromptDraft(settings.state.files, project, "");
  assert.equal(promptEditorContent(settings.state.files, project), "", "clearing must not immediately refill the editor");
  assert.equal(await settings.save("project-a"), false);
  assert.equal(promptEditorContent(settings.state.files, project), "global rules");
  assert.equal(writes, 0);
});

test("editing inherited content saves only the selected layer; clearing restores inheritance", async () => {
  let stored = files().map(file => file.scope === "global" && file.kind === "agents"
    ? { ...file, exists: true, content: "global rules" } : file);
  const requests: Array<{ changes: Array<Pick<PromptSettingsFile, "kind" | "scope" | "content">> }> = [];
  const settings = usePromptSettings((async (_url, options) => {
    if (options?.method === "PATCH") {
      const body = JSON.parse(String(options.body)); requests.push(body);
      stored = stored.map(file => {
        const change = body.changes.find((item: PromptSettingsFile) => item.scope === file.scope && item.kind === file.kind);
        return change ? { ...file, content: change.content.trim() ? change.content : "", exists: !!change.content.trim() } : file;
      });
    }
    return response({ files: stored });
  }) as typeof fetch);
  await settings.load("project-a");
  const project = () => settings.state.files.find(file => file.kind === "agents" && file.scope === "project")!;
  editPromptDraft(settings.state.files, project(), promptEditorContent(settings.state.files, project()) + "\nproject addition");
  assert.equal(await settings.save("project-a"), true);
  assert.equal(requests[0].changes.length, 1);
  assert.deepEqual(requests[0].changes[0], {
    scope: "project", kind: "agents", content: "global rules\nproject addition", revision: "project:agents"
  });
  editPromptDraft(settings.state.files, project(), "");
  assert.equal(promptEditorContent(settings.state.files, project()), "");
  settings.state.expanded = null;
  settings.state.scope = "global";
  settings.state.scope = "project";
  settings.state.expanded = "agents";
  assert.equal(promptEditorContent(settings.state.files, project()), "", "switching views retains the cleared draft");
  assert.equal(await settings.save("project-a"), true);
  assert.equal(project().exists, false);
  assert.equal(promptEditorContent(settings.state.files, project()), "global rules");
  assert.equal(await settings.save("project-a"), false);
  assert.equal(requests.length, 2);
});

test("untouched inherited editors follow upper-layer drafts without becoming dirty", async () => {
  const settings = usePromptSettings((async () => response({ files: files() })) as typeof fetch);
  await settings.load("project-a");
  for (const kind of promptKinds) {
    const project = settings.state.files.find(file => file.kind === kind && file.scope === "project")!;
    const global = settings.state.files.find(file => file.kind === kind && file.scope === "global")!;
    assert.equal(promptEditorContent(settings.state.files, project), "system default");
    editPromptDraft(settings.state.files, global, "global draft");
    assert.equal(promptEditorContent(settings.state.files, project), "global draft");
    assert.equal(project.content, "");
    assert.equal(project.editing, false);
    editPromptDraft(settings.state.files, global, " \n\t");
    assert.equal(promptEditorContent(settings.state.files, global), " \n\t");
    assert.equal(promptEditorContent(settings.state.files, project), "system default");
    assert.equal(project.content, "");
    editPromptDraft(settings.state.files, global, "system default");
    assert.equal(settings.dirty.value, false);
  }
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
