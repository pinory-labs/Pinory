import assert from "node:assert/strict";
import test from "node:test";
import { initialCatalogs } from "../../core/interface-source.ts";
import { interfaceText, preferredInterfaceLanguage } from "./interface-catalogs.ts";
import { currentInterfaceLanguage, setInterfaceLanguage } from "./interface-language.ts";

test("language can be saved to the account before a project is selected", async () => {
  assert.equal(currentInterfaceLanguage(), "en");
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push({ url, init });
    if (url.startsWith("/api/interface-locales?"))
      return new Response(JSON.stringify({ ...initialCatalogs, globalNames: initialCatalogs.names }));
    if (url === "/api/interface-preference")
      return Response.json({ preference: "zh-CN", source: "global", configured: true, projectConfigured: false,
        projectId: null, scopes: { global: true, project: false } });
    return new Response(null, { status: 404 });
  };
  try {
    await setInterfaceLanguage("zh-CN");
    assert.equal(currentInterfaceLanguage(), "zh-CN");
    const save = requests.find(request => request.init?.method === "PUT");
    assert.equal(save?.url, "/api/interface-preference");
    assert.deepEqual(JSON.parse(String(save?.init?.body)), { preference: "zh-CN", scope: "global" });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(preferredInterfaceLanguage(["it-IT"]), "en");
  assert.equal(interfaceText("zh-CN")("opening"), "正在打开 Pinory…");
  assert.equal(interfaceText("en")("opening"), "Opening Pinory…");
});
