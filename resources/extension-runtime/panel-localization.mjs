import { appTranslations, canonicalLocale } from "./localization.mjs";

/** Bind an existing panel document once. Only the parent may change its locale. */
export function bindPanelLocale(catalogs, update, view = window) {
  const translations = appTranslations(catalogs);
  let locale = catalogs.en.language;
  const text = (key, args) => translations.textFor(locale)(key, args);
  function render() {
    const document = view.document;
    document.documentElement.lang = locale;
    for (const node of document.querySelectorAll("[data-text]")) node.textContent = text(node.dataset.text);
    for (const name of ["aria-label", "title", "placeholder", "alt"]) {
      for (const node of document.querySelectorAll(`[data-text-${name}]`)) {
        node.setAttribute(name, text(node.getAttribute(`data-text-${name}`)));
      }
    }
  }
  render();
  view.addEventListener("message", event => {
    if (event.source !== view.parent || event.origin !== view.location.origin || event.data?.type !== "pinory:panel-locale") return;
    const next = canonicalLocale(event.data.locale);
    if (!next || next === locale) return;
    locale = next;
    render();
    update();
  });
  return { text, language: () => locale };
}
