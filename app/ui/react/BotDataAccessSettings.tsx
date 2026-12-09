import { useUiText } from "../app/interface-messages";
import { useEffect, useId, useState } from "react";
import { botApi } from "../app/bot-client.ts";
import type { BotDataAccessCatalog, BotDataAccessPolicy } from "../../shared/bots.ts";

export function BotDataAccessSettings({ projectId, id, onSaved }: { projectId: string; id: string; onSaved?: (policy: BotDataAccessPolicy) => void }) {
  const text = useUiText();
  const headingId = useId();
  const [loaded, setLoaded] = useState<{ catalog: BotDataAccessCatalog; key: string }>();
  const [directory, setDirectory] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<BotDataAccessPolicy>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const requestKey = JSON.stringify([directory, search]);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void botApi<BotDataAccessCatalog>(projectId, `/${id}/data-access`, "GET", undefined, controller.signal, { directory, search })
      .then(value => {
        if (!controller.signal.aborted) {
          setLoaded({ catalog: value, key: requestKey });
          setDraft(current => current ?? value.policy);
        }
      })
      .catch(failure => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : text("botDataAccessLoadFailed")); });
    return () => controller.abort();
  }, [directory, id, projectId, requestKey, search]);

  const catalog = loaded?.catalog;
  const listing = loaded?.key === requestKey ? catalog : undefined;
  const policy = draft ?? catalog?.policy;
  const dirty = Boolean(catalog && draft && JSON.stringify(catalog.policy) !== JSON.stringify(draft));
  const save = async () => {
    if (!policy || busy || !dirty) return;
    setBusy(true); setError(""); setStatus("");
    try {
      const result = await botApi<{ policy: BotDataAccessPolicy }>(projectId, `/${id}/data-access`, "PUT", policy);
      setLoaded(current => current && { ...current, catalog: { ...current.catalog, policy: result.policy } });
      setDraft(result.policy);
      setStatus(text("botDataAccessSaved"));
      onSaved?.(result.policy);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : text("botDataAccessSaveFailed"));
    } finally { setBusy(false); }
  };
  const toggle = (key: "directories" | "extensionData", value: string) => {
    if (!policy || busy) return;
    const selected = policy[key].includes(value);
    setDraft({ ...policy, [key]: selected ? policy[key].filter(item => item !== value) : [...policy[key], value] });
  };
  const crumbs = directory.split("/").filter(Boolean);
  const navigate = (path: string) => {
    setDirectory(path);
    setSearchInput("");
    setSearch("");
  };

  return <section className="bot-data-access-settings" aria-labelledby={headingId}>
    <h3 id={headingId}>{text("botAuthorData")}</h3>
    <p>{text("botAuthorDataHint")}</p>
    <section className="bot-data-access-group" aria-label={text("projectFolders")}>
      <h4>{text("projectFolders")}</h4>
      <div className="bot-data-access-breadcrumb">
        <button type="button" disabled={busy || !directory} onClick={() => navigate("")}>{text("projectRoot")}</button>
        {crumbs.map((part, index) => {
          const path = crumbs.slice(0, index + 1).join("/");
          return <span key={path}> / <button type="button" disabled={busy || path === directory} onClick={() => navigate(path)}>{part}</button></span>;
        })}
      </div>
      <form className="bot-data-access-search" onSubmit={event => { event.preventDefault(); setSearch(searchInput.trim()); }}>
        <input type="search" aria-label={text("searchFoldersAtLevel")} placeholder={text("searchFoldersAtLevel")} maxLength={255}
          value={searchInput} disabled={busy} onChange={event => setSearchInput(event.target.value)} />
        <button type="submit" disabled={busy}>{text("searchAction")}</button>
      </form>
      <ul>
        {listing?.folders.map(folder => <li key={folder.path}>
          <label><input type="checkbox" disabled={busy} checked={policy?.directories.includes(folder.path) ?? false}
            onChange={() => toggle("directories", folder.path)} />{text("readOnlyAccess")}</label>
          <button type="button" className="bot-data-access-folder" disabled={busy} onClick={() => navigate(folder.path)}>📁 {folder.name}</button>
        </li>)}
      </ul>
      {!listing && !error && <p role="status">{text("loadingFolders")}</p>}
      {listing?.hasMoreFolders && <p>{text("folderResultLimit")}</p>}
      {listing && !listing.folders.length && <p>{search ? text("noMatchingFolders") : text("noEligibleSubfolders")}</p>}
      {policy && <p>{policy.directories.length ? text("botGrantedFolders", { v1: policy.directories.join("、") }) : text("botNoGrantedFolders")}</p>}
    </section>
    <section className="bot-data-access-group" aria-label={text("authorProjectExtensionData")}>
      <h4>{text("optionalAuthorProjectExtensionData")}</h4>
      <p>{text("botExtensionDataHint")}</p>
      {catalog?.extensions.length ? <ul>{catalog.extensions.map(extension => <li key={extension.id}>
        <label><input type="checkbox" aria-label={extension.access === "core-vault" ? text("botAllowNamedExtension", { v1: extension.name }) : text("botAllowNamedProjectData", { v1: extension.name })}
          disabled={busy} checked={policy?.extensionData.includes(extension.id) ?? false}
          onChange={() => toggle("extensionData", extension.id)} />{extension.access === "core-vault" ? text("allowUse") : text("allowRead")}</label>
        <span>{extension.name} <small>{extension.kind === "app" ? "App" : extension.kind === "plugin" ? text("plugins") : "Skill"}</small>
          {extension.access === "core-vault" && <small className="bot-data-access-description">{extension.unavailable
            ? text("botSourcePluginDisabled")
            : text("botVaultGrantHint")}</small>}
          {extension.access === "browser-workflows" && <small className="bot-data-access-description">{text("botBrowserGrantHint")}</small>}
        </span>
      </li>)}</ul> : catalog && <p>{text("botNoGrantableExtensionData")}</p>}
    </section>
    {dirty && policy && catalog && <div aria-label={text("botPendingGrantChanges")}>
      {(['directories', 'extensionData'] as const).map(key => {
        const label = (id: string) => key === 'directories' ? id : catalog.extensions.find(item => item.id === id)?.name ?? id;
        const added = policy[key].filter(id => !catalog.policy[key].includes(id)).map(label);
        const removed = catalog.policy[key].filter(id => !policy[key].includes(id)).map(label);
        return <div key={key}>{added.length > 0 && <p>{text("botWillGrant")}{added.join("、")}</p>}
          {removed.length > 0 && <p>{text("botWillRevoke")}{removed.join("、")}</p>}</div>;
      })}
    </div>}
    <button type="button" disabled={busy || !dirty} onClick={() => void save()}>{busy ? text("savingSettingsLabel") : text("saveBotDataAccess")}</button>
    {error && <p role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
  </section>;
}
