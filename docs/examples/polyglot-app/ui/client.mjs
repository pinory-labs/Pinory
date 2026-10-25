import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "pinory-polyglot-example", version: "1.0.0" }, {}, { autoResize: false });
const form = document.querySelector("form"), status = document.querySelector("output"), button = document.querySelector("button");
await app.connect(); status.textContent = "可以计算";
form.onsubmit = async event => {
  event.preventDefault(); button.disabled = true; status.textContent = "计算中…";
  try {
    const response = await fetch(new URL("calculate", app.getHostContext().pinory.httpBaseUrl), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ quantity: Number(form.elements.quantity.value), unitPriceCents: Number(form.elements.price.value) }),
    });
    const payload = await response.json();
    if (!response.ok) throw Error(payload.error ?? `HTTP ${response.status}`);
    status.textContent = `${payload.result.totalCents} 分 · ${payload.result.backend}`;
  } catch (error) { status.textContent = String(error); }
  finally { button.disabled = false; }
};
window.addEventListener("pagehide", () => { void app.close(); });
