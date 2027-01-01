import { App } from "@modelcontextprotocol/ext-apps";
import { z } from "zod/v4";
import { bindAppDraft } from "pinory-app-draft";
const app = new App({ name: "pinory-notes-example", version: "1.0.0" }, { tools: {} }, { autoResize: false });
const draft = document.querySelector("textarea"), status = document.querySelector('[role="status"]');
let saved = { text: "", revision: "empty" }, pending = false, draftVersion = 0, frozen = false;
const dirty = () => draft.value !== saved.text;
const context = () => ({ draft: draft.value, revision: saved.revision, dirty: dirty() });
const publish = async () => {
  await lifecycle.publish();
  await app.updateModelContext({ structuredContent: context() });
};
const message = error => { status.textContent = String(error); };
const renderWork = work => { status.textContent=`Agent: ${work.status}${work.error ? " — "+work.error : ""}`; };
function renderHost() { const host=app.getHostContext(); document.body.classList.toggle("dark",host.theme==="dark"); draft.placeholder=host.pinory.config.placeholder; }
async function call(name,args={}) { const result=await app.callServerTool({name,arguments:args}); if(result.isError)throw Error(result.content.filter(item=>item.type==="text").map(item=>item.text).join("\n"));return result.structuredContent; }
async function request(action, values={}, signal) {
  const response=await fetch(new URL("notes", app.getHostContext().pinory.httpBaseUrl), {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...values}),signal});
  const payload=await response.json();
  if(!response.ok) throw Object.assign(Error(payload.error ?? `HTTP ${response.status}`), { status: response.status });
  return payload.result;
}
async function save({ signal } = {}) {
  if (pending || frozen) return "busy";
  pending = true;
  const text = draft.value;
  try {
    saved = await request("save", { text, expectedRevision: saved.revision }, signal);
    status.textContent = "已保存";
    // A failed context notification does not undo a completed write.
    void publish().catch(message);
    return "saved";
  } catch (error) {
    message(error);
    return signal?.aborted ? "cancelled" : error.status === 409 ? "conflict" : "save_failed";
  } finally { pending = false; }
}
const lifecycle = bindAppDraft(app, {
  read: () => ({ revision: draftVersion, dirty: dirty() }),
  save,
  freeze: value => { frozen = value; draft.readOnly = value; },
});
async function refresh() {
  const wasDirty = dirty(), version = draftVersion, value = await request("read");
  if (wasDirty || dirty() || pending || frozen || version !== draftVersion) return;
  if (value.revision !== saved.revision || value.text !== draft.value) draftVersion += 1;
  saved = value; draft.value = value.text; await publish();
}
const setDraftInput = z.object({ text: z.string().max(100_000), expectedDraft: z.string().max(100_000) }).strict();
app.onlisttools = async () => ({ tools: [
  { name: "read_view_context", description: "Read the visible note draft", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  {
    name: "set_draft", description: "Replace the visible draft only when expectedDraft matches. Does not save the note or start Agent work.",
    inputSchema: { type: "object", properties: {
      text: { type: "string", maxLength: 100_000, description: "New draft text" },
      expectedDraft: { type: "string", maxLength: 100_000, description: "Current draft from read_view_context; prevents overwriting concurrent edits" },
    }, required: ["text", "expectedDraft"], additionalProperties: false },
  },
] });
app.oncalltool = async params => {
  try {
    let value;
    if (params.name === "read_view_context") {
      z.object({}).strict().parse(params.arguments ?? {});
      value = context();
    } else if (params.name === "set_draft") {
      const { text, expectedDraft } = setDraftInput.parse(params.arguments ?? {});
      if (pending || frozen) throw Error("A save or close is in progress; read the draft again after it finishes.");
      if (draft.value !== expectedDraft) throw Error("Draft changed; read_view_context again before editing.");
      draft.value = text; draftVersion += 1;
      // The visible edit is already applied. A context notification failure must
      // not report that the edit failed and encourage replaying it.
      let contextPublished = true;
      try { await publish(); } catch (error) { contextPublished = false; message(error); }
      value = { ...context(), saved: false, contextPublished };
    } else throw Error("Unknown UI tool");
    return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
  }
};
app.onhostcontextchanged = renderHost;
app.setNotificationHandler("pinory/notifications/data-changed",{params:z.object({})},()=>{void refresh().catch(message);});
app.setNotificationHandler("pinory/notifications/agent-work",{params:z.record(z.string(),z.unknown())},renderWork);
app.onteardown = async () => { lifecycle.dispose(); return {}; };
await app.connect();renderHost();void lifecycle.publish().catch(message);void refresh().catch(message);
draft.addEventListener("input",()=>{draftVersion += 1;void publish().catch(message);});
document.querySelector("#save").onclick=()=>save();
document.querySelector("#ask").onclick=async()=>{
  let origin, accepted;
  try {
    // Capture before any asynchronous business work, so switching chats cannot retarget the result.
    origin=await call("pinory.agent.capture",{context:structuredClone(context())});
    accepted=await call("pinory.agent.reply",{originId:origin.id,text:"分析这份笔记草稿，给出建议，不改写笔记。"});
    status.textContent=`请求已接收：${accepted.id}，会话：${accepted.sessionId}`;
    renderWork(await call("pinory.agent.read",{requestId:accepted.id}));
  } catch(error) { message(error); }
  finally { if(origin&&!accepted)await call("pinory.agent.release",{originId:origin.id}).catch(()=>{}); }
};
window.addEventListener("pagehide",()=>{lifecycle.dispose();void app.close();});
