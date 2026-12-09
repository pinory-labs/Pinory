import { createAppClient } from "../../../../resources/extension-runtime/app-client.ts";

// See notes-app for the complete UI build/package template and theme integration.
const app = createAppClient({ name: "HTTP process example", init: () => {} });
await app.ready;
document.querySelector<HTMLButtonElement>("#calculate")!.onclick = async () => {
  const output = document.querySelector<HTMLOutputElement>("#result")!;
  try {
    const response = await fetch(app.getContext()!.httpBaseUrl + "business/calculate", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ quantity: Number(document.querySelector<HTMLInputElement>("#quantity")!.value), unitPriceCents: Number(document.querySelector<HTMLInputElement>("#price")!.value) }) });
    if (!response.ok) throw new Error("计算失败");
    output.textContent = String((await response.json()).totalCents) + " 分";
  } catch (error) { output.textContent = error instanceof Error ? error.message : "请求失败"; }
};
