import assert from "node:assert/strict";
import { cp, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { verificationReport } from "./verification/context.mjs";
import { indexUiLocales } from "../scripts/index-ui-locales.mjs";
import { appTranslations, createLocaleText } from "../resources/extension-runtime/localization.mjs";
import { workspaceThemeTranslator } from "../resources/extension-runtime/workspace-theme-text.ts";
import { InterfaceLocaleStore } from "../app/core/interface-locales.ts";
import { projectPiCategory } from "../app/core/project-pi-layout.ts";

test("the host discovers external catalogs and themes and Apps can index their own catalogs", async t => {
  t.mock.timers.enable({ apis: ["Date"] });
  const root = pathToFileURL(join(verificationReport("third-locale"), "/"));
  const file = path => new URL(path, root);
  const source = path => new URL(`../${path}`, import.meta.url);
  const write = (path, value) => writeFile(file(path), JSON.stringify(value));
  const app = "resources/apps/unit";
  for (const path of ["resources/locales/de", "app/shared",
    "resources/themes/desktop/locales", "resources/themes/standard/locales", `${app}/ui`, `${app}/pinory-locales`])
    await mkdir(file(path), { recursive: true });
  await write("package.json", { type: "module" });
  for (const tag of ["en", "zh-CN"])
    await cp(source(`resources/locales/${tag}`), file(`resources/locales/${tag}`), { recursive: true });
  const store = new InterfaceLocaleStore(join(verificationReport("third-locale"), "resources", "locales"));
  const { catalogs: { en } } = await store.read(["en"]);
  assert.equal((await store.read(["de"])).names.de, undefined);
  await write("resources/locales/de/language.json", { language: "de", name: "Deutsch", sourceVersion: en.sourceVersion });
  await write("resources/locales/de/chat.json", { reviewFileCount: { one: "{count} Datei", other: "{count} Dateien" } });
  for (const theme of ["standard", "desktop"]) {
    await write(`resources/themes/${theme}/locales/en.json`, { name: "Desktop", label: "Work" });
    await write(`resources/themes/${theme}/locales/de.json`, { name: "Schreibtisch" });
  }
  await write(`${app}/pinory-locales/en.json`, { language: "en", sourceVersion: "1", messages: { open: "Open", close: "Close" } });
  await write(`${app}/pinory-locales/de.json`, { language: "de", sourceVersion: "1", messages: { open: "Öffnen" } });
  await indexUiLocales(false, root);
  await indexUiLocales(true, root);
  t.mock.timers.tick(2_001);
  const { catalogs, names } = await store.read(["de-AT", "en"]);
  assert.equal(names.de, "Deutsch");
  const text = createLocaleText({ locale: "de-AT", defaults: catalogs.en, packaged: catalogs });
  assert.equal(text("reviewFileCount", { count: 2 }), "2 Dateien");
  assert.equal(text("opening"), en.messages.opening);
  const themes = await import(file("app/shared/theme-locale-index.ts"));
  const translate = workspaceThemeTranslator({ defaultLanguage: "en", catalogs: themes.desktop }, "de-DE");
  assert.equal(translate({ $text: "name" }), "Schreibtisch");
  assert.equal(translate({ $text: "label" }), "Work");
  const appText = appTranslations((await import(file(`${app}/ui/locale-index.ts`))).catalogs).textFor("de-CH");
  assert.equal(appText("open"), "Öffnen");
  assert.equal(appText("close"), "Close");
  await write("resources/locales/de/chat.json", { reviewFileCount: { other: "{wrong} Dateien" } });
  t.mock.timers.tick(2_001);
  assert.equal((await store.read(["de"])).catalogs.de, undefined);
  await assert.rejects(indexUiLocales(true, root), /does not match source: reviewFileCount/);
});

test("workspace catalogs keep system, global and current-project translations in separate layers", async t => {
  t.mock.timers.enable({ apis: ["Date"] });
  const root = verificationReport("locale-layers");
  const system = join(root, "resources", "locales");
  const global = join(root, "userdata", ".pi", "locales");
  const projectDir = join(root, "project");
  const other = join(root, "other");
  await cp(new URL("../resources/locales/en", import.meta.url), join(system, "en"), { recursive: true });
  const store = new InterfaceLocaleStore(system, global);
  const { catalogs: { en } } = await store.read(["en"]);
  async function pack(directory, messages, tag = "de") {
    const path = join(directory, tag);
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "language.json"), JSON.stringify({ language: tag, name: "Deutsch", sourceVersion: en.sourceVersion }));
    await writeFile(join(path, "workbench.json"), JSON.stringify(messages));
  }
  await pack(system, { chat: "Chat (System)", opening: "Pinory wird geöffnet" });
  await pack(global, { chat: "Chat (Global)", agentName: "Name (Global)", opening: "Global opening" });
  const local = join(projectDir, ".pi", "locales");
  await pack(local, { chat: "Chat (Projekt)", opening: "Override must not apply" });
  await pack(local, { chat: "Le clavardage" }, "fr");
  await mkdir(other);
  t.mock.timers.tick(2_001);
  const selected = await store.read(["de-AT"], { projectDir });
  assert.equal(selected.catalogs.de.messages.opening, "Pinory wird geöffnet");
  assert.equal(selected.workspaceCatalogs.de.messages.chat, "Chat (Projekt)");
  assert.equal(selected.workspaceCatalogs.de.messages.agentName, "Name (Global)");
  assert.equal(selected.workspaceCatalogs.de.messages.opening, "Global opening");
  assert.equal(selected.names.fr, "Deutsch");
  assert.equal((await store.read(["de"], { projectDir: other })).workspaceCatalogs.de.messages.chat, "Chat (Global)");
  const boot = await store.read(["de"]);
  assert.equal(boot.workspaceCatalogs.de.messages.chat, "Chat (Global)");
  assert.equal(boot.workspaceCatalogs.de.messages.opening, "Global opening");
  assert.equal(boot.names.fr, undefined);
  assert.equal(boot.catalogs.de.messages.chat, "Chat (System)");
  assert.equal(boot.catalogs.de.messages.opening, "Pinory wird geöffnet");
  await pack(local, { chat: "Chat updated in the same language" });
  assert.equal((await store.read(["de"], { projectDir })).workspaceCatalogs.de.messages.chat, "Chat (Projekt)");
  t.mock.timers.tick(2_001);
  assert.equal((await store.read(["de"], { projectDir })).workspaceCatalogs.de.messages.chat, "Chat updated in the same language");
  await mkdir(join(other, ".pi"));
  await symlink(local, join(other, ".pi", "locales"), "junction");
  assert.equal((await store.read(["de"], { projectDir: other })).workspaceCatalogs.de.messages.chat, "Chat (Global)");
  assert.equal(projectPiCategory(["locales", "de", "language.json"], "file"), "other");
  assert.equal(projectPiCategory(["locales", "de", "chat.json"], "file"), "other");
  assert.equal(projectPiCategory(["locales", "de", "script.js"], "file"), "unrecognized");
});
