import { useUiText } from "../app/interface-messages";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { createExtensionDataReference, createSharedFileReference, isNativeAbsolutePath, parseExtensionDataReference, parseSharedFileReference } from "../../../resources/extension-runtime/file-references.mjs";
import "./app-file-dialog.css";

export type FileDialogRequest = {
  mode: "open" | "save";
  suggestedName?: string;
  resolve: (value: unknown) => void;
};

type FileLocation = { id: string; name: string; path: string; type: string };
type FileEntry = { name: string; path: string; directory: boolean };
type AppFileDialogProps = {
  request?: FileDialogRequest;
  api: (body: Record<string, unknown>) => Promise<any>;
};

function parentPath(path: string) {
  const parent = (value: string) => value.split("/").slice(0, -1).join("/");
  const shared = parseSharedFileReference(path);
  if (shared) return createSharedFileReference(shared.id, parent(shared.relativePath));
  const data = parseExtensionDataReference(path);
  if (data) return createExtensionDataReference(data.kind, data.id, data.scope, parent(data.relativePath));
  const value = path.replace(/\\/g, "/");
  const prefix = /^(?:[a-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/i.exec(value)?.[0] ?? "";
  const parts = value.slice(prefix.length).split("/").filter(Boolean);
  parts.pop();
  return prefix + parts.join("/");
}

/** React view of the existing platform file picker; the host still owns authorization. */
export function AppFileDialog({ request, api }: AppFileDialogProps) {
  const text = useUiText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [path, setPath] = useState("");
  const [folder, setFolder] = useState("");
  const [listing, setListing] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [locations, setLocations] = useState<FileLocation[]>([]);

  useEffect(() => {
    let active = true;
    setPath(request?.suggestedName ?? "");
    setError("");
    setBusy(false);
    setListing(false);
    setLocations([]);
    if (request?.mode === "open") void api({ operation: "locations" }).then(result => {
      if (!active) return;
      const available: FileLocation[] = result.locations ?? [];
      setLocations(available.filter(({ path }) => !isNativeAbsolutePath(path)
        && (!path.includes("://") || /^pinory-(data|share):\/\//i.test(path))));
    }).catch(cause => {
      if (active) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => { active = false; };
  }, [request, api]);

  if (!request) return null;
  const pickingDestination = request.mode === "save";
  const title = text(pickingDestination ? "appSaveCopy" : "openFile");
  const finish = (value: unknown) => { if (!busy) request.resolve(value); };
  const list = async (value: string) => {
    setBusy(true);
    setError("");
    try {
      const result = await api({ operation: "list", path: value });
      setEntries(result.entries ?? []);
      setTruncated(result.truncated === true);
      setFolder(result.path ?? value);
      if (pickingDestination) {
        const folder = result.path === "." ? "" : result.path ?? value;
        if (!folder || !/^(?:\/|[a-z]:|[a-z][\w+.-]*:\/\/)/i.test(folder)) {
          setPath(previous => [folder, previous.split(/[\\/]/).at(-1) || request.suggestedName].filter(Boolean).join("/"));
        }
      }
      setListing(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const select = (value: string, name: string) => {
    if (pickingDestination) setPath(value);
    else request.resolve({ cancelled: false, file: { path: value, name } });
  };
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const target = await api({ action: "files.destination", path });
      if (target.exists && !window.confirm(text("replaceExistingFile"))) return;
      request.resolve({ status: "selected", path: target.path, ...(target.exists && { version: target.version }) });
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };

  return createPortal(
    <div className="platform-shade" onKeyDown={event => {
      if (event.key === "Escape") { event.stopPropagation(); finish({ status: "cancelled" }); }
    }} onClick={event => { if (event.target === event.currentTarget) finish({ status: "cancelled" }); }}>
      <section className="platform-file-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <header><strong>{title}</strong><button type="button" aria-label={text("closeAction")} disabled={busy} onClick={() => finish({ status: "cancelled" })}>×</button></header>
        <div className="platform-file-actions">
          {pickingDestination && <button type="button" disabled={busy} onClick={() => finish({ status: "download" })}>{text("downloadToDevice")}</button>}
          <button type="button" disabled={busy} onClick={() => void list("")}>{text("browseProjectFiles")}</button>
        </div>
        <div className="platform-file-actions">{locations.map(location => <button type="button" key={location.id} disabled={busy} onClick={() => location.type === "folder" ? void list(location.path) : void select(location.path, location.name)}>{location.name}</button>)}</div>
        {listing && <div className="platform-file-list"><button type="button" disabled={busy || !folder || folder === "."} onClick={() => void list(parentPath(folder))}>{text("parentDirectory")}</button><small>{folder && folder !== "." ? folder : text("projectRoot")}</small>
          {entries.map(entry => <button type="button" key={entry.path} disabled={busy} onClick={() => entry.directory ? void list(entry.path) : void select(entry.path, entry.name)}>{entry.directory ? "▸ " : ""}{entry.name}</button>)}
          {truncated && <small>{text("appDirectoryTruncated")}</small>}
        </div>}
        {pickingDestination && <label>{text("appProjectFilePath")}<input value={path} onChange={event => setPath(event.target.value)} disabled={busy} /></label>}
        {error && <p className="platform-file-error" role="alert">{error}</p>}
        <footer><button type="button" disabled={busy} onClick={() => finish({ status: "cancelled" })}>{text("cancel")}</button>{request.mode === "save" && <button type="button" disabled={busy || !path.trim()} onClick={() => void save()}>{busy ? text("savingFile") : text("saveFile")}</button>}</footer>
      </section>
    </div>, document.body,
  );
}
