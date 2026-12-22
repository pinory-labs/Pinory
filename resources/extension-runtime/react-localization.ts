import { observable, observe, runInAction } from "mobx";
import { useSyncExternalStore } from "react";
import { appTranslations, type LocaleCatalog } from "./localization.mjs";

/** One language state per App instance (the App runs in its own document).
 * Controllers can observe it through MobX; plain React components use the hook. */
export function createAppLanguage<C extends Record<string, LocaleCatalog> & { en: LocaleCatalog }>(catalogs: C) {
  const translations = appTranslations(catalogs);
  const locale = observable.box(translations.language());
  const current = () => locale.get();
  type Key = Extract<keyof C["en"]["messages"], string>;
  const text = (key: Key, args?: Readonly<Record<string, string | number>>) =>
    translations.textFor(current())(key, args);
  const subscribe = (listener: () => void) => observe(locale, listener);
  return {
    current,
    setHostLocale(hostLocale?: string) {
      const tag = translations.language(hostLocale);
      if (typeof document !== "undefined") document.documentElement.lang = tag;
      if (locale.get() !== tag) runInAction(() => locale.set(tag));
    },
    text,
    useText() {
      useSyncExternalStore(subscribe, current);
      return text;
    },
  };
}
