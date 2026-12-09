import { useUiText } from "../app/interface-messages";
import { useEffect, useState, type FormEvent } from "react";
import { ChevronRight, MailPlus } from "lucide-react";
import type { BotInvitationPage } from "../../shared/bots.ts";
import { botApi, needsBotSourceModel } from "../app/bot-client.ts";
import { BotRequestAlert } from "./BotRequestAlert.tsx";

export function BotInvitationPanel({ projectId, id, openService, openModel }: {
  projectId: string; id: string; openService: () => void; openModel?: () => void;
}) {
  const text = useUiText();
  const path = `/${id}/invitations`;
  const [page, setPage] = useState<BotInvitationPage>();
  const [loading, setLoading] = useState(true), [loadError, setLoadError] = useState("");
  const [revision, refresh] = useState(0);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(""), [error, setError] = useState<string | Error>("");
  const canInvite = !page?.sourceProjectIssue && (page?.state === "live" || page?.state === "private");
  const read = (signal?: AbortSignal, after?: string) =>
    botApi<BotInvitationPage>(projectId, path, "GET", undefined, signal, after ? { after } : undefined);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setLoadError("");
    void read(controller.signal).then(result => {
      if (!controller.signal.aborted) setPage(result);
    }).catch(failure => {
      if (!controller.signal.aborted) setLoadError(failure.message);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [projectId, path, revision]);

  const update = async (address: string, enabled: boolean) => {
    if (busy || loading) return;
    setBusy(true); setNotice(""); setError("");
    try {
      await botApi(projectId, path, "PUT", { email: address, enabled });
      setNotice(enabled ? text("botInviteSent", { v1: address }) : text("botInviteRevoked", { v1: address }));
      if (enabled) { setEmail(""); setLoading(true); refresh(value => value + 1); }
      else setPage(current => current && ({ ...current, items: current.items.filter(item => item.email !== address) }));
    } catch (failure) {
      setError(failure instanceof Error ? failure : text("botInviteActionFailed"));
    } finally { setBusy(false); }
  };
  const more = async () => {
    if (!page?.after || busy || loading) return;
    setBusy(true); setError("");
    try {
      const next = await read(undefined, page.after);
      setPage({ ...next, items: [...page.items, ...next.items] });
    } catch (failure) { setError(failure instanceof Error ? failure.message : text("botInviteReadFailed")); }
    finally { setBusy(false); }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (email.trim() && !loadError && canInvite) void update(email.trim(), true);
  };
  const reason = page?.sourceProjectIssue ??
    (page?.state === "paused" ? text("botInvitesPaused") : text("botServiceStopped"));

  return <div className="bot-invitation-panel">
    <div className="bot-invitation-intro">
      <MailPlus size={18} aria-hidden="true" />
      <div><strong>{text("botInviteHeading")}</strong><p>{text("botInviteHint")}</p></div>
    </div>
    {page?.localVaultEnabled && <p className="bot-credential-warning">{text("botInviteCredentialsHint")}</p>}
    {loading && !page && <p role="status">{text("botInvitesLoading")}</p>}
    {loadError && <div className="bot-settings-actions"><p role="alert">{loadError}</p>
      <button type="button" onClick={() => refresh(value => value + 1)}>{text("retryLabel")}</button></div>}
    {!loadError && page && (canInvite ? <form className="bot-invite-form" onSubmit={submit}>
      <label className="bot-settings-field">{text("botGuestEmail")}
        <input type="email" required maxLength={320} value={email} onChange={event => setEmail(event.target.value)}
          placeholder={text("botGuestEmailHint")} disabled={busy} />
      </label>
      <button className="bot-settings-primary" type="submit" disabled={busy || loading || !email.trim()}>{text("invite")}</button>
    </form> : <div className="bot-settings-actions">
      <p className="bot-settings-hint">{reason}</p>
      {page.state !== "retired" && <button type="button" onClick={openService}>{text("viewBotRunConfiguration")} <ChevronRight size={14} /></button>}
    </div>)}
    {notice && <p role="status">{notice}</p>}{error && <BotRequestAlert error={error} openModel={openModel} />}
    {error && page?.state === "private" && !(openModel && needsBotSourceModel(error)) && <div className="bot-settings-actions">
      <button type="button" onClick={openService}>{text("viewBotRunConfiguration")} <ChevronRight size={14} /></button>
    </div>}
    {page && (page.state !== "private" || page.items.length > 0) && <section className="bot-invitation-list" aria-label={text("botInvitedAccounts")}>
      <h3>{text("botInvitedAccounts")}</h3>
      {page.items.length ? <ul>{page.items.map(item => <li key={item.email}>
        <span><strong>{item.email}</strong><small>{item.accepted ? text("invitationAccepted") : text("invitationPending")}</small></span>
        <button type="button" aria-label={text("botRevokeNamedInvitation", { v1: item.email })} disabled={busy || loading || Boolean(loadError)}
          onClick={() => void update(item.email, false)}>{text("revoke")}</button>
      </li>)}</ul> : !page.after && <p className="bot-settings-hint">{text("botNoInvites")}</p>}
      {page.after && <button type="button" disabled={busy || loading || Boolean(loadError)} onClick={() => void more()}>{text("showMore")}</button>}
    </section>}
  </div>;
}
