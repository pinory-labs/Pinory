import { App } from "@modelcontextprotocol/ext-apps";
import { createLocaleText, localeCandidates, parseLocaleCatalog, selectExtensionLocale } from "../../../../resources/extension-runtime/localization.mjs";
import chinese from "./pinory-locales/zh-CN.json";
import english from "./pinory-locales/en.json";

const defaults = parseLocaleCatalog(JSON.stringify(chinese));
const en = parseLocaleCatalog(JSON.stringify(english), { defaults: defaults.messages, sourceVersion: defaults.sourceVersion });
const packaged = { "zh-CN": defaults, en };
const app = new App({ name: "pinory-localized-example", version: "1.0.0" }, {}, { autoResize: false });
const select = document.querySelector("select"), draft = document.querySelector("textarea");
const generate = document.querySelector("#generate");
const generationStatus = document.querySelector("#generation-status");
const generationHint = document.querySelector("#generation-hint");
let pending, generation, renderKey, current;

function render(locale, supplements, base, canGenerate = false) {
  const text = createLocaleText({ locale, defaults, packaged, supplements });
  document.documentElement.lang = locale;
  document.querySelector("h1").textContent = document.title = text("title");
  select.setAttribute("aria-label", text("language"));
  select.options[0].textContent = text("follow");
  draft.placeholder = text("draft");
  draft.setAttribute("aria-label", text("draft"));
  document.querySelector('#items').textContent = text("items", { count: 2 });
  generate.textContent = text("generate");
  generate.hidden = !canGenerate;
  generationHint.hidden = generate.hidden;
  generationHint.textContent = text("generateHint");
  current = { locale, base, text, canGenerate };
}

function catalogUrl(base, language) {
  const url = new URL("locale", base);
  url.searchParams.set("language", language);
  return url;
}

async function refresh() {
  const host = app.getHostContext();
  const locale = selectExtensionLocale({ preference: select.value, hostLocale: host?.locale,
    browserLocale: navigator.language, defaultLocale: defaults.language });
  const base = host?.pinory?.httpBaseUrl ? new URL(host.pinory.httpBaseUrl, location.href).href : undefined;
  const key = JSON.stringify([locale, base]);
  if (renderKey === key) return;
  renderKey = key;
  pending?.abort();
  generation?.abort();
  generationStatus.textContent = "";
  render(locale, {}, base);
  const matching = localeCandidates(locale);
  if (!base || matching.some(language => Object.keys(packaged[language]?.messages ?? {}).length >= Object.keys(defaults.messages).length)) return;
  const controller = new AbortController();
  pending = controller;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
  const supplements = {};
  let canGenerate = false;
  await Promise.all(matching.map(async language => {
    try {
      const response = await fetch(catalogUrl(base, language), { signal });
      if (!response.ok) return;
      const result = await response.json();
      if (result.catalog) supplements[language] = parseLocaleCatalog(JSON.stringify(result.catalog), {
        language, sourceVersion: defaults.sourceVersion, defaults: defaults.messages,
      });
      if (language === locale && result.canGenerate === true) canGenerate = true;
    } catch { /* No accessible or valid supplement: built-in fallbacks still render. */ }
  }));
  if (!controller.signal.aborted) render(locale, supplements, base, canGenerate);
}
generate.addEventListener("click", async () => {
  if (!current?.base || !current.canGenerate || generate.disabled) return;
  const { base, locale, text } = current;
  const controller = new AbortController();
  generation = controller;
  pending?.abort();
  generate.disabled = true;
  generationStatus.textContent = text("generating");
  try {
    const response = await fetch(catalogUrl(base, locale), { method: "POST",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]) });
    if (!response.ok) throw Error("Locale unavailable");
    const catalog = parseLocaleCatalog(await response.text(), { language: locale, sourceVersion: defaults.sourceVersion, defaults: defaults.messages });
    if (!controller.signal.aborted) {
      render(locale, { [locale]: catalog }, base, true);
      generationStatus.textContent = current.text("generated");
    }
  } catch { if (!controller.signal.aborted) generationStatus.textContent = text("generationFailed"); }
  finally { if (generation === controller) { generation = undefined; generate.disabled = false; } }
});
select.addEventListener("change", refresh);
app.onhostcontextchanged = refresh;
if (window.parent !== window) void app.connect().then(refresh).catch(() => {});
addEventListener("pagehide", () => { pending?.abort(); generation?.abort(); void app.close(); }, { once: true });
void refresh();
