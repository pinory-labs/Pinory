import { useInterfaceLanguage } from "../app/interface-language";
import { LogOut, Pencil } from "lucide-react";
import { currentInterfaceText, useUiText } from "../app/interface-messages";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ownerPasswordMinLength } from "../../shared/identity";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import "./owner-account-settings.css";
import { AccountCenterLink, Downloads, useAccountConnections } from './ServiceAccountSettings';
import { describeLoginDevice } from '../../shared/login-device';
import type { AuthStatus, LoginSessionInfo, UserIdentity } from '../../shared/identity';

type OwnerSession = LoginSessionInfo;
type SessionsResponse = { sessions: OwnerSession[]; currentSessionId: string };

function AccountIcon({ kind }: { kind: "user" | "device" | "refresh" }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === "user" ? <><circle cx="12" cy="8" r="3.5" /><path d="M5 21v-2a7 7 0 0 1 14 0v2" /></>
      : kind === "device" ? <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8M12 17v4" /></>
        : <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M6.1 6a8 8 0 0 1 13.5 3M4.4 15A8 8 0 0 0 17.9 18" /></>}
  </svg>;
}

const deviceForms = { phone: "devicePhone", tablet: "deviceTablet", computer: "deviceComputer", device: "deviceGeneric" } as const;

export function OwnerAccountSettings({ user, onNameChanged, projectId, accountServices, managedCenterUrl, onServicesChanged, devicePreference }: { user?: UserIdentity; onNameChanged: (username: string) => void; projectId: string; accountServices?: AuthStatus["accountServices"]; managedCenterUrl?: string; onServicesChanged?: () => Promise<unknown>; devicePreference?: ReactNode }) {
  const text = useUiText();
  const locale = useInterfaceLanguage();
  const loginTime = useMemo(() => new Intl.DateTimeFormat(locale, {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }), [locale]);
  const managed = user?.provider === "oidc";
  const name = user?.username;
  const [editingName, editName] = useState(false);
  const [nameError, setNameError] = useState("");
  const editButton = useRef<HTMLButtonElement>(null);
  const connections = useAccountConnections(projectId, accountServices, onServicesChanged);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [sessions, setSessions] = useState<OwnerSession[]>([]);
  const [currentSessionId, setCurrentSessionId] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const busyRef = useRef(false);
  const sessionsLoaded = useRef(false);

  const request = useCallback(async <T,>(path: string, body?: unknown): Promise<T> => {
    const response = await fetch(`/api/auth/${path}`, {
      method: body === undefined ? "GET" : "POST",
      cache: "no-store",
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const result = await response.json() as T & { error?: string };
    if(response.status===429 && response.headers.has('Retry-After'))throw new Error(currentInterfaceText()('ownerLoginCooldown',{seconds:response.headers.get('Retry-After')!}));
    if (path === "username" && response.status === 401 && result.error === "当前密码不正确") throw new Error(currentInterfaceText()("incorrectCurrentPassword"));
    if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
    return result;
  }, []);

  const perform = useCallback(async (action: () => Promise<void>, reportError = setError) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    reportError("");
    try {
      await action();
    } catch (cause) {
      reportError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  const loadSessions = useCallback(() => perform(async () => {
    const result = await request<SessionsResponse>("sessions");
    setSessions(result.sessions);
    setCurrentSessionId(result.currentSessionId);
  }), [perform, request]);

  useEffect(() => {
    if (sessionsLoaded.current) return;
    sessionsLoaded.current = true;
    void loadSessions();
  }, [loadSessions]);

  const logout = () => perform(async () => {
    await request("logout", {});
    window.location.reload();
  });

  const closeNameEditor = () => {
    editName(false);
    setNameError("");
    editButton.current?.focus();
  };

  const saveName = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const username = String(fields.get("username")).trim();
    void perform(async () => {
      await request("username", { username, currentPassword: fields.get("password") });
      onNameChanged(username);
      closeNameEditor();
    }, setNameError);
  };

  const revoke = (sessionId: string) => perform(async () => {
    await request("sessions/revoke", { sessionId });
    if (sessionId === currentSessionId) {
      window.location.reload();
      return;
    }
    setSessions(items => items.filter(item => item.id !== sessionId));
    setStatus(text("accountSignedOut"));
  });

  const changePassword = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (password !== confirmation) {
      setError(text("newPasswordsDoNotMatch"));
      return;
    }
    void perform(async () => {
      await request("password", { currentPassword, password });
      window.location.reload();
    });
    setCurrentPassword("");
    setPassword("");
    setConfirmation("");
  };

  return <section className="owner-account-settings" aria-label={text("accountSettingsRegion")}>
    <header className="settings-content-heading account-settings-heading">
      <h2>{text("account")}</h2>
    </header>
    {error && <p role="alert" className="settings-save-error">{error}</p>}
    {status && <p role="status" className="settings-inline-status">{status}</p>}
    <section className="account-settings-group" aria-labelledby="account-identity-heading">
      <div className="account-settings-group-heading"><h3 id="account-identity-heading">{text("accountDetails")}</h3></div>
      <div className="account-identity">
        <div className="account-identity-summary">
        <span className="account-avatar"><AccountIcon kind="user" /></span>
        {name && <dl className="account-identity-list"><div>
          <dt>{managed ? text("signInAccount") : text("usernameLabel")}</dt>
          <dd><span>{name}</span>{!managed && <button type="button" ref={editButton} className="account-name-edit"
            aria-label={text("editLoginName")} aria-expanded={editingName} aria-controls={editingName ? "account-name-editor" : undefined}
            onClick={() => { if (!busyRef.current) editingName ? closeNameEditor() : editName(true); }}>
            <Pencil size={12} aria-hidden="true" />{text("rename")}
          </button>}</dd>
        </div></dl>}
        <div className="account-identity-actions">
          {connections.personalAction}
          <AccountCenterLink status={connections.data} managedUrl={managed ? managedCenterUrl : undefined} />
          <Button type="button" variant="ghost" size="sm" className="account-logout" disabled={busy} onClick={() => void logout()}><LogOut aria-hidden="true" />{text("signOut")}</Button>
        </div>
        </div>
        {editingName && !managed && <form id="account-name-editor" className="account-name-editor" aria-label={text("editLoginName")}
          onSubmit={saveName} onKeyDown={event => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.stopPropagation();
            if (!busyRef.current) closeNameEditor();
          }}>
          <div className="account-name-fields">
            <label>{text("newLoginName")}<Input name="username" defaultValue={name} maxLength={80} autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus /></label>
            <label>{text("currentPassword")}<Input name="password" type="password" autoComplete="current-password" required /></label>
          </div>
          {nameError && <p role="alert" className="settings-save-error">{nameError}</p>}
          <div className="account-name-actions">
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={closeNameEditor}>{text("cancel")}</Button>
            <Button type="submit" size="sm" disabled={busy}>{text("saveLoginName")}</Button>
          </div>
        </form>}
      </div>
      {connections.personalDetails}
      {devicePreference}
    </section>
    <section className="account-settings-group" aria-labelledby="account-sessions-heading">
      <div className="account-settings-group-heading">
        <div className="account-sessions-title"><h3 id="account-sessions-heading">{text("signedInDevices")}</h3>{sessions.length > 0 && <span>{text("loginRecordCount", { count: sessions.length })}</span>}</div>
        <Button type="button" variant="ghost" size="sm" className="account-sessions-refresh" aria-label={text("refreshLoginRecords")} title={text("refreshLoginRecords")} disabled={busy} onClick={() => void loadSessions()}><AccountIcon kind="refresh" />{text("refresh")}</Button>
      </div>
      <ul className={`account-session-list${sessions.length > 5 ? " account-session-list-scrollable" : ""}`} aria-label={text("loginRecords")}>
        {sessions.map(session => { const device = describeLoginDevice(session.userAgent); return <li key={session.id} className={session.id === currentSessionId ? "account-session-current" : undefined}>
          <span className="account-session-icon"><AccountIcon kind="device" /></span>
          <div className="account-session-info"><strong>{device.platform ?? text("loginUnknownDevice")} · {device.browser ?? text("loginBrowser")}{session.id === currentSessionId && <span className="account-current-label">{text("currentLogin")}</span>}</strong>
            <span className="account-session-meta">{text("loginActivity", { address: session.ipAddress || text("connectionAddressUnknown"), time: loginTime.format(session.lastActiveAt) })}</span>
            <details className="account-session-details"><summary>{text("loginDetails")}</summary><dl>
              <div><dt>{text("deviceType")}</dt><dd>{text(deviceForms[device.form])}{device.model ? ' · ' + device.model : ''}</dd></div>
              <div><dt>{text("loginTime")}</dt><dd>{loginTime.format(session.createdAt)}</dd></div>
              <div><dt>{text("loginExpiry")}</dt><dd>{loginTime.format(session.expiresAt)}</dd></div>
              <div><dt>{text("browserIdentifier")}</dt><dd>{session.userAgent || text("missingBrowserIdentifier")}</dd></div>
            </dl></details>
          </div>
          <Button type="button" variant="ghost" size="sm" className="account-session-logout" disabled={busy} onClick={() => void (managed ? logout() : revoke(session.id))}>
            {session.id === currentSessionId ? text("signOutCurrentLogin") : text("signOutThisLogin")}
          </Button>
        </li>; })}
        {!busy && !error && sessions.length === 0 && <li className="settings-empty-state">{text("noLoginRecords")}</li>}
      </ul>
      {busy && sessions.length === 0 && <p className="settings-inline-status" role="status">{text("loadingLoginRecords")}</p>}
      <p className="account-session-note">{text("loginDeviceHint")}</p>
    </section>
    {connections.systemSettings}
    {managed ? <p className="settings-inline-status">{text("managedLoginHint")}</p> : <form className="account-settings-group account-password-form" onSubmit={changePassword}>
      <div className="account-settings-group-heading"><div><h3>{text("changePassword")}</h3><p>{text("changePasswordSignOutHint")}</p></div></div>
      <div className="account-password-fields">
        <label>{text("currentPassword")} <Input className="h-[36px]" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} type="password" autoComplete="current-password" required /></label>
        <label><span className="account-password-label"><span>{text("newPassword")}</span><small>{text("minPasswordCharacters", { count: ownerPasswordMinLength })}</small></span><Input className="h-[36px]" value={password} onChange={event => setPassword(event.target.value)} type="password" autoComplete="new-password" minLength={ownerPasswordMinLength} required /></label>
        <label>{text("repeatNewPassword")} <Input className="h-[36px]" value={confirmation} onChange={event => setConfirmation(event.target.value)} type="password" autoComplete="new-password" minLength={ownerPasswordMinLength} required /></label>
      </div>
      <div className="account-password-actions"><span>{text("signInWithNewPassword")}</span><Button type="submit" size="sm" disabled={busy}>{text("changePasswordAndSignOut")}</Button></div>
    </form>}
    {connections.data?.canManageDownloads && <Downloads projectId={projectId}/>}
    {(managed || connections.data) && <DownloadSources key={projectId} projectId={projectId} managed={managed} />}
  </section>;
}

type DownloadSettings = { configured?: unknown; effective?: unknown; managed: boolean; pending: boolean; custom?: boolean };
function DownloadSources({ projectId, managed }: { projectId: string; managed: boolean }) {
  const zh = useInterfaceLanguage() === "zh-CN";
  const [data, setData] = useState<DownloadSettings>(), [value, setValue] = useState("");
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  async function request(action: "get" | "save" | "reset") {
    if (busy) return;
    setBusy(true); setError(""); setSaved(false);
    try {
      const url = `/api/platform/connection/download-sources?${new URLSearchParams({projectId})}`;
      const response = await fetch(url, action === "get" ? {} : {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ configured: action === "reset" ? null : JSON.parse(value) })
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? body.error ?? response.statusText);
      setData(body); setValue(JSON.stringify(body.configured ?? {}, null, 2)); setSaved(action !== "get");
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  return <details className="account-settings-group" onToggle={e => {
    if (e.currentTarget.open && !data) void request("get");
  }}>
    <summary>{zh ? "下载源配置" : "Download sources"}</summary>
    {busy && <p role="status">{zh ? "处理中…" : "Working…"}</p>}
    {error && <p role="alert">{error}</p>}
    {saved && <p role="status">{zh ? "已保存" : "Saved"}</p>}
    {data && (managed || data.managed ? <p>{data.pending ? (zh ? "正在使用内置源，等待账号系统同步" : "Using built-in sources until account settings sync")
      : data.custom ? (zh ? "由账号系统指定" : "Managed by the account system")
      : (zh ? "账号系统使用内置源" : "Built-in sources selected by the account system")}</p> : <>
      <label>{zh ? "运行时和项目依赖 (JSON)" : "Runtimes and project dependencies (JSON)"}
        <textarea className="w-full font-mono" rows={8} spellCheck={false} disabled={busy} value={value}
          onChange={e=>{setValue(e.target.value);setSaved(false);}} /></label>
      <details><summary>{zh ? "生效配置" : "Effective configuration"}</summary>
        <pre className="overflow-auto">{JSON.stringify(data.effective,null,2)}</pre></details>
      <div className="account-password-actions">
        <Button type="button" size="sm" disabled={busy} onClick={()=>void request("reset")}>{zh ? "恢复默认" : "Reset to defaults"}</Button>
        <Button type="button" size="sm" disabled={busy} onClick={()=>void request("save")}>{zh ? "保存" : "Save"}</Button>
      </div>
    </>)}
  </details>;
}
