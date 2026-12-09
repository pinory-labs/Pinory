import assert from "node:assert/strict";
import test from "node:test";
import { interfaceText, preferredInterfaceLanguage } from "./interface-catalogs.ts";

test("fresh browsers start in English; saved choices survive reload and only system follows the browser", async t => {
  const key = "pinory.interface-language", values = new Map<string, string>();
  t.mock.method(globalThis, "navigator", () => ({ languages: ["zh-CN"] }), { getter: true });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
  }});
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  let version = 0;
  const reload = () => import(`./interface-language.ts?reload=${++version}`) as Promise<typeof import("./interface-language.ts")>;
  const first = await reload();
  assert.equal(first.currentInterfaceLanguage(), "en");
  first.setInterfaceLanguage("system");
  assert.equal(values.get(key), "system");
  assert.equal((await reload()).currentInterfaceLanguage(), "zh-CN");
  first.setInterfaceLanguage("en");
  assert.equal((await reload()).currentInterfaceLanguage(), "en");
  first.setInterfaceLanguage("zh-CN");
  assert.equal((await reload()).currentInterfaceLanguage(), "zh-CN");
  values.set(key, "bogus");
  assert.equal((await reload()).currentInterfaceLanguage(), "en");
  assert.equal(preferredInterfaceLanguage(["it-IT"]), "en");
  assert.equal(interfaceText("zh-CN")("opening"), "正在打开 Pinory…");
  assert.equal(interfaceText("en")("opening"), "Opening Pinory…");
});
