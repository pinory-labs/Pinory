import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "pinory-polyglot-example", version: "1.0.0" }, {}, { autoResize: false });
const form = document.querySelector("form"), status = document.querySelector("output"), button = document.querySelector("button");
await app.connect(); status.textContent = "已连接";
form.onsubmit = async event => {
  event.preventDefault(); button.disabled = true; status.textContent = "计算中…";
  try {
    const value = await app.callServerTool({ name: "calculate", arguments: { quantity: Number(form.elements.quantity.value), unitPriceCents: Number(form.elements.price.value) } });
    if (value.isError) throw Error(value.content.filter(item => item.type === "text").map(item => item.text).join("\n"));
    status.textContent = `${value.structuredContent.totalCents} 分 · ${value.structuredContent.backend}`;
  } catch (error) { status.textContent = String(error); }
  finally { button.disabled = false; }
};
window.addEventListener("pagehide", () => { void app.close(); });
