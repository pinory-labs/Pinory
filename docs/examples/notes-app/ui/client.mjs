import { App } from "@modelcontextprotocol/ext-apps";
import { z } from "zod/v4";
const app = new App({ name: "pinory-notes-example", version: "1.0.0" }, { tools: {} }, { autoResize: false });
const draft = document.querySelector("textarea"), status = document.querySelector('[role="status"]');
let saved = { text: "", revision: "empty" }, pending = false;
const dirty = () => draft.value !== saved.text;
const context = () => ({ draft: draft.value, revision: saved.revision, dirty: dirty() });
const publish = () => app.updateModelContext({ structuredContent: context() });
const message = error => { status.textContent = String(error); };
const renderWork = work => { status.textContent=`Agent: ${work.status}${work.error ? " — "+work.error : ""}`; };
function renderHost() { const host=app.getHostContext(); document.body.classList.toggle("dark",host.theme==="dark"); draft.placeholder=host.pinory.config.placeholder; }
async function call(name,args={}) { const result=await app.callServerTool({name,arguments:args}); if(result.isError)throw Error(result.content.filter(item=>item.type==="text").map(item=>item.text).join("\n"));return result.structuredContent; }
async function request(action, values={}) {
  const response=await fetch(new URL("notes", app.getHostContext().pinory.httpBaseUrl), {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...values})});
  const payload=await response.json();if(!response.ok)throw Error(payload.error ?? `HTTP ${response.status}`);return payload.result;
}
async function refresh() { const wasDirty=dirty(), value=await request("read"); if(wasDirty||dirty()||pending)return; saved=value;draft.value=value.text;await publish(); }
app.onlisttools = async () => ({ tools: [{ name: "read_view_context", description: "Read the visible note draft", inputSchema: { type: "object" } }] });
app.oncalltool = async params => { if(params.name!=="read_view_context")throw Error("Unknown UI tool"); return {content:[{type:"text",text:JSON.stringify(context())}],structuredContent:context()}; };
app.onhostcontextchanged = renderHost;
app.setNotificationHandler("pinory/notifications/data-changed",{params:z.object({})},()=>{void refresh().catch(message);});
app.setNotificationHandler("pinory/notifications/agent-work",{params:z.record(z.string(),z.unknown())},renderWork);
await app.connect();renderHost();void refresh().catch(message);
draft.addEventListener("input",()=>{void publish().catch(message);});
document.querySelector("#save").onclick=async()=>{ if(pending)return;pending=true;const text=draft.value;try{saved=await request("save",{text,expectedRevision:saved.revision});status.textContent="已保存";await publish();}catch(error){message(error);}finally{pending=false;} };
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
window.addEventListener("pagehide",()=>{void app.close();});
