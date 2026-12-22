import { App } from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "HTTP process example", version: "1.0.0" }, {}, { autoResize: false });
await app.connect();
addEventListener("pagehide", () => { void app.close(); }, { once: true });
document.querySelector<HTMLButtonElement>("#calculate")!.onclick = async () => {
  const output = document.querySelector<HTMLOutputElement>("#result")!;
  try {
    const context = app.getHostContext() as { pinory?: { httpBaseUrl?: string } };
    if (!context.pinory?.httpBaseUrl) throw new Error("业务接口不可用");
    const base = new URL(context.pinory.httpBaseUrl, location.href);
    const response = await fetch(new URL("business/calculate", base), { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ quantity: Number(document.querySelector<HTMLInputElement>("#quantity")!.value), unitPriceCents: Number(document.querySelector<HTMLInputElement>("#price")!.value) }) });
    if (!response.ok) throw new Error("计算失败");
    output.textContent = String((await response.json()).totalCents) + " 分";
  } catch (error) { output.textContent = error instanceof Error ? error.message : "请求失败"; }
};
