import { useUiText, currentInterfaceText } from "../app/interface-messages";
import { Building2, ChevronDown, ExternalLink, Link2, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { AccountConnection, AccountConnectionMode, AccountSystemStatus, ServiceAccount } from "../../shared/platform-services";
import type { AuthStatus } from "../../shared/identity";
import { Button, buttonVariants } from "./components/ui/button";
import { Input } from "./components/ui/input";
import "./service-account-settings.css";
import { useInterfaceLanguage } from "../app/interface-language";

const mib = 1024 * 1024;
type DownloadCache = { capacity: number; optOut: boolean; used: number };
export function Downloads({ projectId }: { projectId: string }) {
  const request = useAccountRequest(projectId);
  const text = useUiText(), language = useInterfaceLanguage();
  const [data, setData] = useState<DownloadCache>();
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  async function run(method = "GET", body?: unknown) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { setData(await request<DownloadCache>("connection/download-cache", method, body)); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  return <details onToggle={event => {
    if (event.currentTarget.open && !data && !error) void run();
  }}>
    <summary>{text("downloadsAndCache")}</summary>
    {busy && <p role="status">{text("working")}</p>}
    {error && <p role="alert">{error} {!data && <button type="button" onClick={() => void run()}>{text("retryAction")}</button>}</p>}
    {data && <form key={`${data.capacity}:${data.optOut}`} onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      void run("PUT", { capacity: Number(fields.get("size")) * mib, optOut: fields.has("optOut") });
    }}>
      <label><input type="checkbox" name="optOut" disabled={busy} defaultChecked={data.optOut}/> {text("downloadCacheNoUpload")}</label>
      <label>{text("downloadCacheLimit")} <input name="size" type="number" min="0" max="16777216" required disabled={busy} defaultValue={data.capacity / mib}/></label>
      <span>{text("downloadCacheUsed", { size: Math.ceil(data.used / mib).toLocaleString(language) })}</span>
      <button disabled={busy}>{text("saveAction")}</button>
      <button type="button" disabled={busy} onClick={() => void run("DELETE")}>{text("downloadCacheClear")}</button>
    </form>}
  </details>;
}

type PendingConnection = AccountConnection & { mode: AccountConnectionMode; inSystemSettings: boolean };

class AccountRequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function useAccountRequest(projectId: string) {
  return useMemo(() => async function request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const response = await fetch(`/api/platform/${path}?${new URLSearchParams({ projectId })}`, {
      method,
      cache: "no-store",
      ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const result = await response.json();
    if (!response.ok) throw new AccountRequestError(response.status, result.error ?? currentInterfaceText()("accountServiceUnavailable"));
    return result;
  }, [projectId]);
}

function VerificationLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer"
    className={buttonVariants({ size: "sm" })}>
    {children}<ExternalLink size={13} aria-hidden="true" />
  </a>;
}

export function AccountCenterLink({ status, managedUrl }: { status?: AccountSystemStatus; managedUrl?: string }) {
  const text = useUiText();
  const managed = status?.mode === "managed";
  const issuer = managed ? status.connection?.issuer : status?.accounts[0]?.issuer;
  const href = managedUrl ?? (issuer && new URL(issuer).origin);
  if (!href) return null;
  return <a href={href} target="_blank" rel="noopener noreferrer"
    className={buttonVariants({ variant: "ghost", size: "sm" })}>
    <ExternalLink aria-hidden="true" />{text("accountAdmin")}
  </a>;
}

function ConnectionRow({ account, busy, onRefresh, onDisconnect }: {
  account: ServiceAccount;
  busy: boolean;
  onRefresh: () => void;
  onDisconnect?: () => void;
}) {
  const text = useUiText();
  const origin = new URL(account.issuer);
  const name = account.directory?.name ?? account.name;
  return <div className="account-system-row">
    <span className="account-system-icon"><Link2 aria-hidden="true" /></span>
    <div className="account-system-info">
      <div className="account-system-title">
        <strong>{name}</strong>
        <span className="account-system-badge" data-state={account.state}>
          {account.state === "connected" ? text("accountLinked") : account.state === "expired" ? text("accountAuthorizationExpired") : text("accountConnectionProblem")}
        </span>
      </div>
      <p>{account.username || text("onlineAccount")}{name !== origin.host && <> · {origin.host}</>}</p>
      {account.error && account.state !== "connected" && <p>{account.error}</p>}
      {account.state === "connected" && account.modelError && <p>{account.modelError}</p>}
    </div>
    <div className="account-system-actions">
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onRefresh} aria-label={text("refreshAccountConnection")} title={text("refreshAccountConnection")}>
        <RefreshCw size={14} aria-hidden="true" />
      </Button>
      {onDisconnect && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onDisconnect}>{text("unlinkAccount")}</Button>}
    </div>
  </div>;
}

function ManagedConnection({ connection, accounts, busy, onRefresh }: {
  connection: NonNullable<AccountSystemStatus["connection"]>;
  accounts: ServiceAccount[];
  busy: boolean;
  onRefresh: (id: string) => void;
}) {
  const text = useUiText();
  const origin = new URL(connection.issuer);
  const ownAccount = accounts.find(account => account.issuer === connection.issuer);
  const delegations = ownAccount?.directory?.delegations ?? [];
  return <div className="account-system-card">
    <div className="account-system-row">
      <span className="account-system-icon"><Building2 aria-hidden="true" /></span>
      <div className="account-system-info">
        <div className="account-system-title">
          <strong>{connection.name}</strong><span className="account-system-badge" data-state="connected">{text("multiUserMode")}</span>
        </div>
        <p>{text("accountServiceManagedAt", { host: origin.host })}</p>
        {ownAccount?.error && ownAccount.state !== "connected" && <p>{ownAccount.error}</p>}
        {ownAccount?.state === "connected" && ownAccount.modelError && <p>{ownAccount.modelError}</p>}
      </div>
      <div className="account-system-actions">
        {ownAccount && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => onRefresh(ownAccount.id)}
          aria-label={text("refreshAccountConnection")} title={text("refreshAccountConnection")}>
          <RefreshCw size={14} aria-hidden="true" />
        </Button>}
      </div>
    </div>
    {delegations.length > 0 && <div className="account-system-shared">
      <span>{text("sharedOrganizationAccounts")}</span>
      <ul>{delegations.map(account => <li key={account.id}>{account.name}
        {account.status === "loading" ? ` · ${text("accountSharedUpdating")}` : account.error ? ` · ${text("accountSharedUnavailable")}` : ""}</li>)}</ul>
    </div>}
    <div className="account-system-footer">
      <p>{text("accountManagedHint")}</p>
    </div>
  </div>;
}

function ConnectionConfirmation({ flow, busy, onCancel }: { flow: PendingConnection; busy: boolean; onCancel: () => void }) {
  const text = useUiText();
  return <div className="account-system-row">
    <span className="account-system-icon"><Link2 aria-hidden="true" /></span>
    <div className="account-system-info">
      <div className="account-system-title"><strong role="status">{text("awaitingConfirmation")}</strong></div>
      <p>{flow.mode === "managed" ? text("confirmManagedConnection") : text("confirmAccountLink")}</p>
      <details className="account-system-code">
        <summary>{text("viewVerificationCode")}</summary><code>{flow.userCode}</code>
      </details>
    </div>
    <div className="account-system-actions">
      <VerificationLink href={flow.verificationUrl}>{text("openVerification")}</VerificationLink>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>{text("cancel")}</Button>
    </div>
  </div>;
}

export function useAccountConnections(projectId: string, features: AuthStatus["accountServices"], onChanged?: () => Promise<unknown>) {
  const request = useAccountRequest(projectId);
  const text = useUiText();
  const [data, setData] = useState<AccountSystemStatus>();
  const [address, setAddress] = useState<string>();
  const [baseUrl, setBaseUrl] = useState(() => location.origin);
  const [managedSetup, setManagedSetup] = useState(false);
  const [flow, setFlow] = useState<PendingConnection>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [errorMode, setErrorMode] = useState<AccountConnectionMode>("personal");

  const load = async () => {
    const next = await request<AccountSystemStatus>("connection");
    setData(next);
  };
  useEffect(() => {
    if (!features) return;
    let closed = false;
    void request<AccountSystemStatus>("connection").then(async next => {
      if (closed) return;
      setData(next);
      if (next.mode === "managed") {
        const updated = await request<AccountSystemStatus>("accounts/delegations");
        if (!closed) { setData(updated); await onChanged?.(); }
      }
    }).catch(cause => { if (!closed) setError(cause.message); });
    return () => { closed = true; };
  }, [Boolean(features), request]);

  useEffect(() => {
    if (!flow) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await request<{ state: string; error?: string }>("connection/" + flow.id);
        if (disposed) return;
        if (next.state === "failed") {
          setError(next.error ?? text("accountConnectFailed"));
          setFlow(undefined);
        } else if (next.state === "connected") {
          if (flow.mode === "managed") {
            location.replace("/");
            return;
          }
          await load();
          if (disposed) return;
          setFlow(undefined);
          setError("");
          await onChanged?.();
        } else {
          timer = setTimeout(() => void poll(), 1500);
        }
      } catch (cause) {
        if (disposed) return;
        // Successful takeovers invalidate the local session before the next poll.
        if (flow.mode === "managed" && cause instanceof AccountRequestError && cause.status === 401) {
          location.replace("/");
          return;
        }
        setError(cause instanceof Error ? cause.message : text("accountConnectFailed"));
        if (cause instanceof AccountRequestError && cause.status < 500) setFlow(undefined);
        else timer = setTimeout(() => void poll(), 3000);
      }
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [flow, onChanged, request]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : text("uiOperationFailed"));
    } finally {
      setBusy(false);
    }
  };

  const canManageBinding = data?.mode === "personal" && data.canManageBinding;
  const account = data?.mode === "personal" ? data.accounts[0] : undefined;
  const boundAddress = data?.defaultAddress ?? '';
  const previous = data?.binding && !data.binding.active ? data.binding : undefined;
  const formAddress = address ?? (data?.binding?.active ? new URL(data.binding.issuer).origin : boundAddress);
  const canReconnect = account?.state === "expired";
  useEffect(() => {
    if (!features || !account || account.state === "connected" || busy || flow) return;
    let closed = false;
    const reconcile = () => {
      void request<AccountSystemStatus>("connection").then(next => {
        if (!closed) setData(next);
      }).catch(() => { /* Keep the last known status until the host is reachable. */ });
    };
    window.addEventListener("focus", reconcile);
    window.addEventListener("online", reconcile);
    return () => {
      closed = true;
      window.removeEventListener("focus", reconcile);
      window.removeEventListener("online", reconcile);
    };
  }, [Boolean(features), account, busy, flow, request]);
  const startConnection = (mode: AccountConnectionMode, selectedAddress?: string) => {
    if (!canManageBinding) return;
    if (mode === 'managed' && !confirm(text("confirmSwitchManaged"))) return;
    const inSystemSettings = selectedAddress !== undefined;
    setErrorMode(inSystemSettings ? "managed" : "personal");
    void run(async () => {
      const next = await request<AccountConnection>("connection", "POST", {
        mode,
        ...(inSystemSettings && { address: selectedAddress.trim() }),
        ...(mode === "managed" && { baseUrl, name: document.title || "Pinory" }),
      });
      setFlow({ ...next, mode, inSystemSettings });
    });
  };
  const unlink = (id: string) => void run(async () => {
    setErrorMode("personal");
    if (!confirm(text("confirmUnlinkAccount"))) return;
    await request("accounts/" + id, "DELETE");
    await load();
    await onChanged?.();
  });
  const refresh = (id: string) => void run(async () => {
    setErrorMode(data?.mode ?? "personal");
    try {
      await request("accounts/" + id + "/refresh", "POST", {});
    } catch (cause) {
      const next = await request<AccountSystemStatus>("connection");
      setData(next);
      if (cause instanceof AccountRequestError && next.accounts.some(item => item.id === id && item.error === cause.message)) return;
      throw cause;
    }
    await load();
    await onChanged?.();
    if (data?.mode === "managed")
      setData(await request<AccountSystemStatus>("accounts/delegations"));
  });

  if (!features) return {};
  const message = error && <p role="alert" className="settings-save-error">{error}</p>;
  const loading = !data && <div className="account-system-card">
      <div className="account-system-row">
        <p className="account-system-message" role={error ? undefined : "status"}>{error ? text("accountConnectionStatusFailed") : text("loadingAccountConnection")}</p>
        {error && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(load)}>{text("retryLabel")}</Button>}
      </div>
    </div>;
  const pending = flow && <ConnectionConfirmation flow={flow} busy={busy} onCancel={() => void run(async () => {
    await request("connection/" + flow.id, "DELETE");
    setFlow(undefined);
  })} />;
  const managedConnection = data?.mode === "managed" && data.connection && <ManagedConnection connection={data.connection} accounts={data.accounts} busy={busy} onRefresh={refresh} />;
  const personalAction = features.personalBinding && canManageBinding && !flow && !previous && (!account || (canReconnect && account.issuer === boundAddress + '/api/auth')) &&
    <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => startConnection("personal")}><Link2 />{text(account ? "reconnectAccountService" : "linkOnlineAccount")}</Button>;
  const personalDetails = <>
    {(!features.systemSettings || (data && errorMode === "personal")) && message}
    {!features.systemSettings && (loading || managedConnection)}
    {(previous || account || (flow && !flow.inSystemSettings)) && <div className="account-system-card">
      {flow && !flow.inSystemSettings ? pending : <>
          {previous && canManageBinding && <div className="account-system-row"><span>{text('previousAccountSystem')}: {new URL(previous.issuer).host}</span><Button size="sm" variant="ghost" disabled={busy} onClick={()=>void run(async()=>{setErrorMode("personal");if(!confirm(text('confirmUnlinkAccount')))return;await request('connection/previous-issuer','DELETE',{issuer:previous.issuer});await load();await onChanged?.();})}>{text('unlinkAccount')}</Button></div>}
          {account && <ConnectionRow account={account} busy={busy || !!flow} onRefresh={() => refresh(account.id)}
            onDisconnect={canManageBinding ? () => unlink(account.id) : undefined} />}
      </>}
    </div>}
  </>;
  const systemSettings = features.systemSettings && <section className="account-settings-group account-system-settings" aria-labelledby="account-system-heading">
    <div className="account-settings-group-heading"><h3 id="account-system-heading">{text("accountService")}</h3></div>
    {(!data || errorMode === "managed") && message}
    {loading || managedConnection || (canManageBinding && <div className="account-system-card">
      {flow?.inSystemSettings ? pending : <><form className="account-system-form" onSubmit={event => {
        event.preventDefault();
        startConnection(managedSetup ? "managed" : "personal", formAddress);
      }}>
          <label htmlFor="account-system-address">
            {text("accountServiceUrl")}
            <Input id="account-system-address" type="url" required placeholder={text("accountServiceUrlExample")}
              value={formAddress} disabled={busy} onChange={event => setAddress(event.target.value)} />
          </label>
          {managedSetup && <label htmlFor="account-system-host-url">
              {text("pinoryPublicUrl")}
              <Input id="account-system-host-url" type="url" required value={baseUrl} disabled={busy} onChange={e => setBaseUrl(e.target.value)} />
          </label>}
          <Button type="submit" size="sm" disabled={busy || !!flow || (!managedSetup && !!account && !canReconnect && formAddress === new URL(account.issuer).origin)}>
            {text(managedSetup ? "connectAccountService" : "bindAccount")}
          </Button>
        </form>
        <button type="button" className="account-system-switch" aria-expanded={managedSetup}
          disabled={busy || !!flow} onClick={() => { setManagedSetup(!managedSetup); if (errorMode === "managed") setError(""); }}>
          <Building2 size={15} aria-hidden="true" /><span>{text(managedSetup ? "backToPersonalUse" : "switchToMultiUser")}</span><ChevronDown size={15} aria-hidden="true" />
        </button></>}
      </div>)}
  </section>;
  return { data, personalAction, personalDetails, systemSettings };
}
