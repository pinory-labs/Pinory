import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "pinory-polyglot-example", version: "1.0.0" }, {}, { autoResize: false });
const form = document.querySelector("form"), status = document.querySelector("output");
const history = document.querySelector("ul"), queue = document.querySelector("#queue");
let busy = false;

async function request(input) {
  const response = await fetch(new URL("calculate", app.getHostContext().pinory.httpBaseUrl), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input)
  });
  const payload = await response.json();
  if (!response.ok) throw Error(payload.error ?? `HTTP ${response.status}`);
  return payload.result;
}

async function refresh() {
  const data = await request({ action: "read" });
  history.replaceChildren(...data.results.map(item => {
    const row = document.createElement("li");
    row.textContent = `${item.totalCents} 分 · ${item.backend}`;
    return row;
  }));
  document.querySelector("#jobs").textContent = `等待后台计算：${data.jobs.filter(job => job.status === "queued").length}`;
}

async function submit(action) {
  if (busy || !form.reportValidity()) return;
  busy = true;
  for (const button of form.querySelectorAll("button")) button.disabled = true;
  status.textContent = action === "queue" ? "正在登记…" : "计算中…";
  try {
    const result = await request({ action, quantity: Number(form.elements.quantity.value), unitPriceCents: Number(form.elements.price.value) });
    status.textContent = action === "queue"
      ? result.registered ? "已登记，关闭页面后仍将计算" : "已保存，后台尚未同步。请确认已启用后台运行，再重新启用以同步。"
      : `${result.totalCents} 分 · ${result.backend}`;
    await refresh();
  } catch (error) { status.textContent = String(error); }
  finally {
    busy = false;
    for (const button of form.querySelectorAll("button")) button.disabled = false;
  }
}

form.onsubmit = event => { event.preventDefault(); void submit("calculate"); };
queue.onclick = () => { void submit("queue"); };
document.querySelector("#refresh").onclick = () => { void refresh().catch(error => { status.textContent = String(error); }); };
await app.connect();
try { await refresh(); status.textContent = "可以计算"; }
catch (error) { status.textContent = String(error); }
window.addEventListener("pagehide", () => { void app.close(); }, { once: true });
