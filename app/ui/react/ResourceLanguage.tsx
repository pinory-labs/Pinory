import { useState } from "react";
import { refreshAccountInterfaceLanguage, useInterfaceLanguageNames, useLanguageLoadState } from "../app/interface-language";
import { setExtensionLanguage, useExtensionPreference } from "../app/extension-language";
import { useUiText } from "../app/interface-messages";

export function ResourceLanguage({ label, languages, value, disabled, change }: {
  label: string; languages: readonly string[]; value?: string; disabled?: boolean; change: (tag?: string) => void;
}) {
  const text = useUiText();
  const names = useInterfaceLanguageNames();
  const tags = [...new Set(["en", ...languages])];
  if (tags.length < 2 && !value) return null;
  return <label className="workspace-customization-row">{label}
    <select value={value && tags.includes(value) ? value : value ? "en" : ""} disabled={disabled}
      onChange={event => change(event.target.value || undefined)}>
      <option value="">{text("followPinory")}</option>
      {tags.map(tag => <option key={tag} lang={tag} value={tag}>
        {names[tag] ?? new Intl.DisplayNames([tag], { type: "language" }).of(tag) ?? tag}
      </option>)}
    </select>
  </label>;
}

export function LanguageLoadError() {
  const text = useUiText();
  return <small role="alert" className="settings-save-error">{text("languageUnavailable")}{" "}
    <button type="button" onClick={() => refreshAccountInterfaceLanguage()}>{text("retryAction")}</button>
  </small>;
}

export function ExtensionLanguage({ kind, id, languages }: { kind: "app" | "plugin"; id: string; languages?: string[] }) {
  const text = useUiText();
  const value = useExtensionPreference(kind, id);
  const names = useInterfaceLanguageNames();
  const loadState = useLanguageLoadState();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const change = async (language?: string) => {
    setPending(true);
    setFailed(false);
    try { await setExtensionLanguage(kind, id, language); }
    catch { setFailed(true); }
    finally { setPending(false); }
  };
  return <>
    <ResourceLanguage label={text("extensionLanguage")} languages={languages ?? Object.keys(names)}
      value={value} disabled={pending || loadState !== "ready"} change={change} />
    {loadState === "failed" ? <LanguageLoadError/> : failed && <small role="alert" className="settings-save-error">{text("languageSaveFailed")}</small>}
  </>;
}
