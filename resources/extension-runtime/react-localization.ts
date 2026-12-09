import { observable, observe } from "mobx";
import { useSyncExternalStore } from "react";
import { canonicalLocale, createLocaleText, localeCandidates, parseLocaleCatalog, type LocaleMessage } from "./localization.mjs";

type Catalog = { language: string; sourceVersion: string; messages: Record<string, LocaleMessage> };

/** One language state per App instance (the App runs in its own document).
 * Controllers can observe it through MobX; plain React components use the hook. */
export function createAppLanguage<C extends Catalog>(source: C, catalogs: readonly Catalog[]) {
  const defaults = parseLocaleCatalog(JSON.stringify(source));
  const packaged = Object.fromEntries(catalogs.map(catalog => {
    const parsed = parseLocaleCatalog(JSON.stringify(catalog), {
      sourceVersion: defaults.sourceVersion, defaults: defaults.messages,
    });
    return [parsed.language, parsed];
  }));
  const supported = (tag: string | undefined) => localeCandidates(tag)
    .find(candidate => candidate === defaults.language || Object.hasOwn(packaged, candidate)) ?? defaults.language;
  const locale = observable.box(supported(globalThis.navigator?.language));
  const current = () => locale.get();
  const translations = new Map([defaults.language, ...Object.keys(packaged)].map(tag =>
    [tag, createLocaleText({ locale: tag, defaults, packaged })]));
  type Key = Extract<keyof C["messages"], string>;
  const text = (key: Key, args?: Readonly<Record<string, string | number>>) =>
    translations.get(current())!(key, args);
  const subscribe = (listener: () => void) => observe(locale, listener);
  return {
    current,
    setHostLocale(hostLocale?: string) {
      const tag = supported(canonicalLocale(hostLocale) ?? globalThis.navigator?.language);
      if (typeof document !== "undefined") document.documentElement.lang = tag;
      locale.set(tag);
    },
    text,
    useText() {
      useSyncExternalStore(subscribe, current);
      return text;
    },
  };
}
