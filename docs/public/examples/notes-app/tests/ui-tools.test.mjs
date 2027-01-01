import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { draftSdk } from "../build.mjs";

// Bundle the actual page entry and validation; mock only the host SDK and DOM.
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("../ui/client.mjs", import.meta.url))],
  bundle: true, write: false, format: "esm", platform: "browser", alias: { "pinory-app-draft": draftSdk },
  plugins: [{ name: "mock-host", setup(build) {
    build.onResolve({ filter: /^@modelcontextprotocol\/ext-apps$/ }, () => ({ path: "host", namespace: "mock" }));
    build.onLoad({ filter: /.*/, namespace: "mock" }, () => ({ contents: `
      export class App {
        constructor(info, capabilities) { globalThis.app = this; this.capabilities = capabilities; }
        async connect() {
          if (!this.onlisttools || !this.oncalltool) throw Error('Register handlers before connect');
        }
        getHostContext() { return { theme: 'light', pinory: { config: { placeholder: '' }, httpBaseUrl: 'https://mock.invalid/' } }; }
        async updateModelContext(value) {
          if (globalThis.failPublish) throw Error('Context unavailable');
          globalThis.published = value.structuredContent;
        }
        async callServerTool() { throw Error('UI draft tools must not call backend or Agent tools'); }
        setNotificationHandler(name, schema, handler) { globalThis.handlers[name] = handler; }
        setRequestHandler(name, schema, handler) { globalThis.handlers[name] = handler; }
        async notification(value) { globalThis.notifications[value.method] = value.params; }
        async close() {}
      }
    ` }));
  } }],
});
// esbuild removes ESM imports; the entry uses top-level await.
const source = `(async () => { ${bundle.outputFiles[0].text}\n })()`;
const flush = () => new Promise(resolve => setImmediate(resolve));
async function fixture({ delayRead = false } = {}) {
  const elements = new Map();
  for (const id of ["textarea", '[role="status"]', "#save", "#ask"]) {
    elements.set(id, { value: "", textContent: "", addEventListener(name, callback) { this[name] = callback; } });
  }
  const requests = [];
  const reads = [];
  let stored = { text: "Stored note", revision: "v1" };
  let delaySave = false;
  let finishSave;
  const scope = vm.createContext({
    URL, console, structuredClone, setTimeout, clearTimeout, AbortController, AbortSignal, handlers: {}, notifications: {},
    document: { querySelector: id => elements.get(id), body: { classList: { toggle() {} } } },
    window: { addEventListener() {} },
    async fetch(url, options) {
      const body = JSON.parse(options.body);
      requests.push(body);
      if (body.action === "read" && delayRead) await new Promise(resolve => reads.push(resolve));
      if (body.action === "save") {
        if (delaySave) await new Promise(resolve => { finishSave = resolve; });
        stored = { text: body.text, revision: "v2" };
      }
      return { ok: true, async json() { return { result: { ...stored } }; } };
    },
  });
  await vm.runInContext(source, scope);
  await flush();
  return {
    scope, requests, elements, reads,
    stored: () => stored,
    delaySave() { delaySave = true; }, finishSave() { finishSave(); },
    prepare(mode, signal = new AbortController().signal) {
      const { revision } = scope.notifications["pinory/notifications/draft"];
      return scope.handlers["pinory/prepare-close"]({ mode, revision, requestId: "close", expiresAt: Date.now() + 1500 }, { mcpReq: { signal } });
    },
    release() { scope.handlers["pinory/notifications/release-close"]({ requestId: "close" }); },
    async call(name, args = {}) { return JSON.parse(JSON.stringify(await scope.app.oncalltool({ name, arguments: args }))); },
  };
}

test("discovers read and edit tools; edits visible textarea without saving or backend calls", async () => {
  const f = await fixture();
  assert.ok(f.scope.app.capabilities.tools);
  const { tools } = await f.scope.app.onlisttools();
  assert.deepEqual(Array.from(tools, tool => tool.name), ["read_view_context", "set_draft"]);
  const before = (await f.call("read_view_context")).structuredContent;
  assert.equal(before.draft, "Stored note");
  const result = await f.call("set_draft", { text: "New draft", expectedDraft: before.draft });
  assert.equal(result.structuredContent.draft, "New draft");
  assert.equal(f.elements.get("textarea").value, "New draft");
  assert.equal(result.structuredContent.dirty, true);
  assert.equal(result.structuredContent.saved, false);
  assert.equal(f.scope.published.dirty, true);
  assert.equal(f.stored().text, "Stored note");
  assert.equal(f.requests.some(request => request.action === "save"), false);
});

test("rejects stale drafts, invalid arguments and unknown tools without changing text", async () => {
  const f = await fixture();
  for (const args of [
    { text: "x", expectedDraft: "old" }, { text: 1, expectedDraft: "Stored note" },
    { text: "x" }, { text: "x", expectedDraft: "Stored note", save: true },
    { text: "x".repeat(100001), expectedDraft: "Stored note" },
  ]) assert.equal((await f.call("set_draft", args)).isError, true);
  assert.equal((await f.call("unknown")).isError, true);
  assert.equal(f.elements.get("textarea").value, "Stored note");
  assert.equal(f.requests.length, 1);
});

test("reports an applied edit if publishing context fails", async () => {
  const f = await fixture();
  f.scope.failPublish = true;
  const result = await f.call("set_draft", { text: "Applied", expectedDraft: "Stored note" });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.contextPublished, false);
  assert.equal(f.elements.get("textarea").value, "Applied");
  assert.equal(f.stored().text, "Stored note");
});

test("late initial read cannot overwrite an edit, including an edit to empty text", async () => {
  const f = await fixture({ delayRead: true });
  assert.equal((await f.call("set_draft", { text: "", expectedDraft: "" })).isError, undefined);
  f.reads.shift()();
  await flush();
  assert.equal(f.elements.get("textarea").value, "");
  assert.equal(f.stored().text, "Stored note");
});

test("data notification refresh preserves a dirty draft", async () => {
  const f = await fixture();
  await f.call("set_draft", { text: "Unsaved", expectedDraft: "Stored note" });
  f.scope.handlers["pinory/notifications/data-changed"]();
  await flush();
  assert.equal(f.elements.get("textarea").value, "Unsaved");
  assert.equal(f.stored().text, "Stored note");
});

test("rejects UI edit during save; only the save button persists text", async () => {
  const f = await fixture();
  await f.call("set_draft", { text: "To save", expectedDraft: "Stored note" });
  f.delaySave();
  const saving = f.elements.get("#save").onclick();
  assert.equal((await f.call("set_draft", { text: "Other", expectedDraft: "To save" })).isError, true);
  f.finishSave();
  await saving;
  assert.equal(f.stored().text, "To save");
  assert.equal(f.scope.published.dirty, false);
});

test("save and close uses the note's versioned write and freezes the prepared revision", async () => {
  const f = await fixture();
  await f.call("set_draft", { text: "Saved by close", expectedDraft: "Stored note" });
  assert.equal((await f.prepare("save")).status, "ready");
  assert.equal(f.stored().text, "Saved by close");
  assert.equal(f.elements.get("textarea").readOnly, true);
  assert.equal((await f.call("set_draft", { text: "Too late", expectedDraft: "Saved by close" })).isError, true);
  f.release();
  assert.equal(f.elements.get("textarea").readOnly, false);
});

test("discard only reserves the draft; a new edit during save leaves the view unreserved", async () => {
  const f = await fixture();
  const textarea = f.elements.get("textarea");
  await f.call("set_draft", { text: "Unsaved", expectedDraft: "Stored note" });
  assert.equal((await f.prepare("discard")).status, "ready");
  assert.equal(f.requests.some(request => request.action === "save"), false);
  f.release();
  f.delaySave();
  const saving = f.prepare("save");
  textarea.value = "A newer edit"; textarea.input();
  f.finishSave();
  assert.equal((await saving).status, "draft_changed");
  assert.equal(f.stored().text, "Unsaved");
  assert.equal(textarea.value, "A newer edit");
  assert.equal(textarea.readOnly, false);
});
