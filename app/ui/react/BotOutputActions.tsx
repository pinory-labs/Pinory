import { useState } from "react";
import { useBotExpiry } from "./useBotExpiry.ts";
import { useInterfaceLanguage } from "../app/interface-language";
import { useUiText } from "../app/interface-messages";

function projectDownloadUrl(projectId: string, path: string) {
  return `/api/attachments?${new URLSearchParams({ operation: "download", projectId, path })}`;
}

export function BotOutputActions({ projectId, files, expiresAt }: {
  projectId: string; files: readonly { name: string; href: string; savedPath?: string }[]; expiresAt?: number;
}) {
  const locale = useInterfaceLanguage(), text = useUiText();
  const expired = useBotExpiry(expiresAt);
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState("");
  async function save(href: string) {
    setBusy(href); setError("");
    try {
      const response = await fetch(href, { method: "POST" });
      const data = await response.json() as { path?: string; error?: string };
      if (!response.ok || !data.path) throw new Error(data.error ?? text("saveFileFailed"));
      setSaved(previous => ({ ...previous, [href]: data.path! }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : text("saveFileFailed"));
    } finally { setBusy(undefined); }
  }
  return <div className="bot-output-actions">
    {expiresAt !== undefined && <small>{expired ? text("botOutputExpired") : <>{text("botOutputDeadlineBefore")}
      <time dateTime={new Date(expiresAt).toISOString()}>{new Date(expiresAt).toLocaleString(locale)}</time>
      {text("botOutputDeadlineAfter")}</>}</small>}
    {files.map(({ href, name, savedPath }) => <div className="bot-output-file" key={href}>
      <span>{name}</span>
      {saved[href] || savedPath ? <a href={projectDownloadUrl(projectId, saved[href] || savedPath!)} title={saved[href] || savedPath}>{text("savedToProject")}</a> : !expired && <>
        <button type="button" disabled={Boolean(busy)} onClick={() => void save(href)}>{text(busy === href ? "savingFile" : "saveToProject")}</button>
        <a href={href} aria-label={text("downloadFile", { name })}>{text("download")}</a>
      </>}
    </div>)}
    {error && <small role="alert">{error}</small>}
  </div>;
}
