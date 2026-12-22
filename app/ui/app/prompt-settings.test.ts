import assert from "node:assert/strict";
import test from "node:test";
import { promptEditorContent, PromptSettingsController } from "./prompt-settings.ts";
import { promptKinds, type PromptSettingsFile } from "../../shared/prompt-settings.ts";

function files(): PromptSettingsFile[] {
  return (["builtin", "global", "project"] as const).flatMap(scope => promptKinds.map(kind => ({
    kind, scope, exists: scope === "builtin", path: `/${scope}/${kind}.md`, content: scope === "builtin" ? "system default" : "", revision: `${scope}:${kind}`
  })));
}
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

test("project and global drafts submit together without copying inherited content", async () => {
  const requests: Array<{ projectId: string; changes: unknown[] }> = [];
  const settings = new PromptSettingsController((async (_url, options) => {
    if (!options?.body) return response({ files: files() });
    const body = JSON.parse(String(options.body)); requests.push(body);
    return response({ files: files().map(file => ({ ...file, content: body.changes.find((change: PromptSettingsFile) => change.kind === file.kind && change.scope === file.scope)?.content ?? file.content })) });
  }) as typeof fetch);
  await settings.load("project-a");
  assert.equal(settings.dirty, false);
  const project = () => settings.state.files.find(file => file.kind === "agents" && file.scope === "project")!;
  const global = () => settings.state.files.find(file => file.kind === "agents" && file.scope === "global")!;
  assert.equal(project().content, ""); assert.equal(global().content, "");
  settings.edit("project", "agents", "project rules");
  settings.edit("global", "agents", "common rules");
  assert.equal(settings.dirty, true);
  assert.equal(await settings.save("project-a"), true);
  assert.equal(requests[0]?.changes.length, 2);
  assert.equal(requests[0]?.projectId, "project-a");
  assert.equal(settings.dirty, false);
  assert.equal(await settings.save("project-a"), false);
  assert.equal(requests.length, 1);
});

test("empty layers stay empty and viewing upper rules never creates an override", async () => {
  let writes = 0;
  const settings = new PromptSettingsController((async (_url, options) => {
    if (options?.method === "PATCH") ++writes;
    return response({ files: files().map(file => file.scope === "global" && file.kind === "agents"
      ? { ...file, exists: true, content: "global rules" } : file) });
  }) as typeof fetch);
  await settings.load("project-a");
  const project = () => settings.state.files.find(file => file.kind === "agents" && file.scope === "project")!;
  assert.equal(promptEditorContent(settings.state.files, project()), "");
  assert.equal(project().content, "");
  assert.equal(await settings.save("project-a"), false);
  settings.edit("project", "agents", "custom draft");
  assert.equal(settings.dirty, true);
  settings.edit("project", "agents", "");
  assert.equal(settings.dirty, false);
  assert.equal(project().content, "");
  settings.edit("project", "agents", "");
  assert.equal(promptEditorContent(settings.state.files, project()), "", "clearing must not immediately refill the editor");
  assert.equal(await settings.save("project-a"), false);
  assert.equal(promptEditorContent(settings.state.files, project()), "");
  assert.equal(writes, 0);
});

test("isolated projects can view global rules without editing or submitting them", async () => {
  let writes = 0;
  const settings = new PromptSettingsController((async (_url, options) => {
    if (options?.method === "PATCH") ++writes;
    return response({ files: files().map(file => file.scope === "global" ? { ...file, content: "global rules" } : file) });
  }) as typeof fetch);
  settings.setGlobalEditable(false);
  await settings.load("isolated-project");
  settings.setScope("global");
  settings.edit("global", "agents", "must be ignored");
  assert.equal(settings.state.scope, "global");
  assert.equal(settings.state.files.find(file => file.scope === "global" && file.kind === "agents")?.content, "global rules");
  assert.equal(settings.dirty, false);
  assert.equal(await settings.save("isolated-project"), false);
  assert.equal(writes, 0);
  settings.setScope("project");
  settings.edit("project", "agents", "project rule");
  assert.equal(settings.dirty, true);
});

test("revoking global edits discards global drafts while retaining the visible scope and project draft", async () => {
  const settings = new PromptSettingsController((async () => response({ files: files() })) as typeof fetch);
  await settings.load("project-a");
  settings.edit("global", "agents", "global draft");
  settings.edit("project", "agents", "project draft");
  settings.setScope("global");
  settings.setGlobalEditable(false);
  assert.equal(settings.state.scope, "global");
  assert.equal(settings.state.files.find(file => file.scope === "global" && file.kind === "agents")?.content, "");
  assert.equal(settings.state.files.find(file => file.scope === "project" && file.kind === "agents")?.content, "project draft");
  settings.edit("global", "agents", "ignored");
  assert.equal(settings.state.files.find(file => file.scope === "global" && file.kind === "agents")?.content, "");
});

test("editing an empty layer saves only its addition; clearing removes only that layer", async () => {
  let stored = files().map(file => file.scope === "global" && file.kind === "agents"
    ? { ...file, exists: true, content: "global rules" } : file);
  const requests: Array<{ changes: Array<Pick<PromptSettingsFile, "kind" | "scope" | "content">> }> = [];
  const settings = new PromptSettingsController((async (_url, options) => {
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
  settings.edit("project", "agents", "project addition");
  assert.equal(await settings.save("project-a"), true);
  assert.equal(requests[0].changes.length, 1);
  assert.deepEqual(requests[0].changes[0], {
    scope: "project", kind: "agents", content: "project addition", revision: "project:agents"
  });
  settings.edit("project", "agents", "");
  assert.equal(promptEditorContent(settings.state.files, project()), "");
  settings.toggle("agents");
  settings.setScope("global");
  settings.setScope("project");
  settings.toggle("agents");
  assert.equal(promptEditorContent(settings.state.files, project()), "", "switching views retains the cleared draft");
  assert.equal(await settings.save("project-a"), true);
  assert.equal(project().exists, false);
  assert.equal(promptEditorContent(settings.state.files, project()), "");
  assert.equal(await settings.save("project-a"), false);
  assert.equal(requests.length, 2);
});

test("upper-layer edits never fill empty lower-layer editors", async () => {
  const settings = new PromptSettingsController((async () => response({ files: files() })) as typeof fetch);
  await settings.load("project-a");
  for (const kind of promptKinds) {
    const project = () => settings.state.files.find(file => file.kind === kind && file.scope === "project")!;
    const global = () => settings.state.files.find(file => file.kind === kind && file.scope === "global")!;
    assert.equal(promptEditorContent(settings.state.files, project()), "");
    settings.edit("global", kind, "global draft");
    assert.equal(promptEditorContent(settings.state.files, project()), "");
    assert.equal(project().content, "");
    assert.equal(project().editing, false);
    settings.edit("global", kind, " \n\t");
    assert.equal(promptEditorContent(settings.state.files, global()), " \n\t");
    assert.equal(promptEditorContent(settings.state.files, project()), "");
    assert.equal(project().content, "");
    settings.edit("global", kind, "");
    assert.equal(settings.dirty, false);
  }
});

test("failed saves retain drafts and switching projects discards stale responses", async () => {
  let resolveOld!: (response: Response) => void;
  const settings = new PromptSettingsController((async (url, options) => {
    if (options?.method === "PATCH") return response({ error: "规则文件已修改" }, 409);
    if (String(url).includes("old-project")) return new Promise<Response>(done => { resolveOld = done; });
    return response({ files: files() });
  }) as typeof fetch);
  const old = settings.load("old-project");
  await settings.load("current-project");
  settings.edit("project", "agents", "keep draft");
  resolveOld(response({ files: [] })); await old;
  assert.equal(settings.state.projectId, "current-project");
  assert.equal(settings.state.files.length, 9);
  await assert.rejects(settings.save("current-project"), /已修改/);
  assert.equal(settings.dirty, true);
  assert.equal(settings.state.files.find(file => file.kind === "agents" && file.scope === "project")?.content, "keep draft");
  await assert.rejects(settings.save("wrong-project"), /Wait for the rules/);
});

test("duplicate saves share one request while edits made during saving remain unsaved", async () => {
  let complete!: (value: Response) => void;
  let writes = 0;
  const settings = new PromptSettingsController((async (_url, options) => {
    if (options?.method !== "PATCH") return response({ files: files() });
    ++writes;
    return new Promise<Response>(resolve => { complete = resolve; });
  }) as typeof fetch);
  await settings.load("project-a");
  settings.edit("project", "agents", "submitted");
  const first = settings.save("project-a");
  assert.equal(settings.save("project-a"), first);
  assert.equal(writes, 1);
  settings.edit("project", "agents", "newer draft");
  complete(response({ files: files().map(file => file.scope === "project" && file.kind === "agents"
    ? { ...file, exists: true, content: "submitted", revision: "new" } : file) }));
  await first;
  const file = settings.state.files.find(file => file.scope === "project" && file.kind === "agents")!;
  assert.equal(file.content, "newer draft");
  assert.equal(file.savedContent, "submitted");
  assert.equal(file.revision, "new");
  assert.equal(settings.dirty, true);
});

test("switching project cancels a pending save and ignores its late response", async () => {
  let complete!: (value: Response) => void;
  let signal: AbortSignal | undefined;
  const settings = new PromptSettingsController((async (_url, options) => {
    if (options?.method !== "PATCH") return response({ files: files() });
    signal = options.signal as AbortSignal;
    return new Promise<Response>(resolve => { complete = resolve; });
  }) as typeof fetch);
  await settings.load("project-a");
  settings.edit("project", "agents", "old draft");
  const pending = settings.save("project-a");
  await settings.load("project-b");
  assert.equal(signal?.aborted, true);
  settings.edit("project", "agents", "new project draft");
  complete(response({ files: [] }));
  await pending;
  assert.equal(settings.state.projectId, "project-b");
  assert.equal(settings.state.files.length, 9);
  assert.equal(settings.state.feedback, "");
  assert.equal(settings.state.files.find(file => file.scope === "project" && file.kind === "agents")?.content, "new project draft");
});
