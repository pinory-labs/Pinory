import { App } from "@modelcontextprotocol/ext-apps";

export type Item = { id: string; title: string; done: boolean };
const app = new App({ name: "pinory-standalone-web-example", version: "1.0.0" }, {}, { autoResize: false });
const ready = app.connect();

async function request(action: string, items?: Item[]): Promise<Item[]> {
  await ready;
  const context = app.getHostContext() as { pinory: { httpBaseUrl: string } };
  const response = await fetch(new URL("items", context.pinory.httpBaseUrl), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, items })
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error ?? "数据请求失败");
  return result.items;
}

export function load(): Promise<Item[]> { return request("read"); }
export async function save(items: Item[]): Promise<void> { await request("save", items); }
addEventListener("pagehide", () => { void app.close(); }, { once: true });
