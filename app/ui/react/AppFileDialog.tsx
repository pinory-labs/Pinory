import { useEffect, useState, type ChangeEvent } from "react";
import { createPortal } from "react-dom";
import type { PlatformFile } from "../../../resources/extension-runtime/platform-contract";
import "./app-file-dialog.css";

export type FileDialogRequest = {
  mode: "open" | "save";
  file?: PlatformFile;
  accept?: string;
  resolve: (value: unknown) => void;
};

type FileLocation = { id: string; name: string; path: string; type: string };
type FileEntry = { name: string; path: string; directory: boolean };
type AppFileDialogProps = {
  request?: FileDialogRequest;
  api: (body: Record<string, unknown>) => Promise<any>;
};

function parentPath(path: string) {
  const value = path.replace(/\\/g, "/");
  const prefix = /^(?:[a-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/i.exec(value)?.[0] ?? "";
  const parts = value.slice(prefix.length).split("/").filter(Boolean);
  parts.pop();
  return prefix + parts.join("/");
}

/** React view of the existing platform file picker; the host still owns authorization. */
export function AppFileDialog({ request, api }: AppFileDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [path, setPath] = useState("");
  const [directoryInput, setDirectoryInput] = useState("");
  const [folder, setFolder] = useState("");
  const [listing, setListing] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [locations, setLocations] = useState<FileLocation[]>([]);

  useEffect(() => {
    let active = true;
    setPath(request?.file?.path ?? request?.file?.name ?? "");
    setError("");
    setBusy(false);
    setListing(false);
    setLocations([]);
    if (request) void api({ operation: "locations" }).then(result => {
      if (active) setLocations(result.locations ?? []);
    }).catch(cause => {
      if (active) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => { active = false; };
  }, [request, api]);

  if (!request) return null;
  const finish = (value: unknown) => { if (!busy) request.resolve(value); };
  const list = async (value: string) => {
    setBusy(true);
    setError("");
    try {
      const result = await api({ operation: "list", path: value });
      setEntries(result.entries ?? []);
      setTruncated(result.truncated === true);
      setFolder(value);
      setListing(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const select = async (value: string) => {
    if (request.mode === "save") { setPath(value); return; }
    setBusy(true);
    setError("");
    try {
      const result = await api({ operation: "read", path: value });
      request.resolve({ cancelled: false, file: result.file });
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      if (file.size > 15 * 1024 * 1024) throw new Error("文件不能超过 15 MB");
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      request.resolve({ cancelled: false, file: { name: file.name, mimeType: file.type || "application/octet-stream", size: file.size, contentBase64: btoa(binary) } });
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const save = async () => {
    if (!request.file) return;
    setBusy(true);
    setError("");
    try {
      let expectedVersion: string | undefined;
      let existing: PlatformFile | undefined;
      try { existing = (await api({ operation: "read", path })).file; }
      catch { /* Exclusive creation still rejects existing or inaccessible files. */ }
      if (existing) {
        if (!window.confirm("此文件已存在，要替换它吗？")) return;
        expectedVersion = existing.version;
      }
      request.resolve(await api({ operation: "save", path, contentBase64: request.file.contentBase64, expectedVersion }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const download = () => {
    if (!request.file) return;
    try {
      if (request.file.size > 15 * 1024 * 1024) throw new Error("文件不能超过 15 MB");
      const bytes = Uint8Array.from(atob(request.file.contentBase64), character => character.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: request.file.mimeType }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = request.file.name.replace(/[\/]/g, "_");
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      finish({ status: "download-started", name: request.file.name });
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };

  return createPortal(
    <div className="platform-shade" onKeyDown={event => {
      if (event.key === "Escape") { event.stopPropagation(); finish({ status: "cancelled" }); }
    }} onClick={event => { if (event.target === event.currentTarget) finish({ status: "cancelled" }); }}>
      <section className="platform-file-dialog" role="dialog" aria-modal="true" aria-label={request.mode === "open" ? "打开文件" : "保存文件"}>
        <header><strong>{request.mode === "open" ? "打开文件" : "保存文件"}</strong><button type="button" aria-label="关闭" disabled={busy} onClick={() => finish({ status: "cancelled" })}>×</button></header>
        <p>{request.mode === "open" ? "选择服务器原文件，或从当前设备导入内容。设备导入的内容无法直接写回设备原文件。" : "另存到服务器，或下载到当前设备。每个文件最多 15 MB。"}</p>
        <div className="platform-file-actions">
          {request.mode === "open" ? <label className="platform-file-button">从本机选择<input type="file" accept={request.accept} disabled={busy} onChange={event => void importFile(event)} /></label> : <button type="button" disabled={busy} onClick={download}>下载到本机</button>}
          <button type="button" disabled={busy} onClick={() => void list("")}>浏览项目文件</button>
        </div>
        <div className="platform-file-actions">{locations.map(location => <button type="button" key={location.id} disabled={busy} onClick={() => location.type === "folder" ? void list(location.path) : void select(location.path)}>{location.name}</button>)}</div>
        <details><summary>前往服务器路径</summary><form className="platform-file-actions" onSubmit={event => { event.preventDefault(); void list(directoryInput); }}><input value={directoryInput} onChange={event => setDirectoryInput(event.target.value)} aria-label="服务器目录" placeholder="项目相对目录或服务器绝对目录" /><button disabled={busy}>前往目录</button></form></details>
        {listing && <div className="platform-file-list"><button type="button" disabled={busy} onClick={() => void list(parentPath(folder))}>← 上一级</button><small>{folder || "项目根目录"}</small>
          {entries.map(entry => <button type="button" key={entry.path} disabled={busy} onClick={() => entry.directory ? void list(entry.path) : void select(entry.path)}>{entry.directory ? "▸ " : ""}{entry.name}</button>)}
          {truncated && <small>文件较多，仅列出前 1000 项，请进入具体目录。</small>}
        </div>}
        {request.mode === "save" && <label>服务器文件路径<input value={path} onChange={event => setPath(event.target.value)} placeholder="相对项目的路径，或服务器绝对路径" disabled={busy} /></label>}
        {error && <p className="platform-file-error" role="alert">{error}</p>}
        <footer><button type="button" disabled={busy} onClick={() => finish({ status: "cancelled" })}>取消</button>{request.mode === "save" && <button type="button" disabled={busy || !path.trim()} onClick={() => void save()}>{busy ? "正在保存…" : "保存文件"}</button>}</footer>
      </section>
    </div>, document.body,
  );
}
