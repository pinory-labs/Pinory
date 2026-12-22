import assert from "node:assert/strict";
import test from "node:test";
import { initialCatalogs } from "#interface-source";
import { parseLocaleCatalog } from "../../../resources/extension-runtime/localization.mjs";
import { defaultInterfaceLanguage, interfaceLanguages, interfaceText, isInterfaceLanguage, preferredInterfaceLanguage } from "./interface-catalogs.ts";

test("each released host language has the complete source catalog and compatible parameters", () => {
  const defaults = initialCatalogs.catalogs[defaultInterfaceLanguage];
  for (const [language, catalog] of Object.entries(initialCatalogs.catalogs)) {
    const parsed = parseLocaleCatalog(JSON.stringify(catalog), {
      language, sourceVersion: defaults.sourceVersion, defaults: defaults.messages,
    });
    assert.deepEqual(Object.keys(parsed.messages).sort(), Object.keys(defaults.messages).sort(), language);
    assert.ok(Object.values(parsed.messages).every(value => typeof value !== "string" || value.trim()), language);
  }
});

test("host language negotiation, plural forms and fallback work without changing candidates or stored IDs", () => {
  assert.equal(preferredInterfaceLanguage(["qaa-CA", "en-GB"]), "en");
  assert.equal(preferredInterfaceLanguage(["zh-Hans-SG", "en-US"]), "zh-CN");
  assert.equal(preferredInterfaceLanguage(["bad_locale", "qaa-CA"]), defaultInterfaceLanguage);
  for (const tag of Object.keys(interfaceLanguages)) {
    assert.equal(preferredInterfaceLanguage([tag]), tag);
    if (!tag.includes("-") && !isInterfaceLanguage(`${tag}-AT`))
      assert.equal(preferredInterfaceLanguage([`${tag}-AT`]), tag);
  }
  assert.equal(isInterfaceLanguage("constructor"), false);
  const text = interfaceText("en");
  assert.equal(text("reviewFileCount", { count: 1 }), "1 file");
  assert.equal(text("reviewFileCount", { count: 2 }), "2 files");
});
