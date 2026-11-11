import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ownerPasswordMinLength } from "../../shared/identity";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import "./owner-account-settings.css";

type OwnerSession = { id: string; createdAt: number };
type SessionsResponse = { sessions: OwnerSession[]; currentSessionId: string };

function AccountIcon({ kind }: { kind: "user" | "device" | "refresh" | "logout" }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === "user" ? <><circle cx="12" cy="8" r="3.5" /><path d="M5 21v-2a7 7 0 0 1 14 0v2" /></>
      : kind === "device" ? <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8M12 17v4" /></>
        : kind === "refresh" ? <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M6.1 6a8 8 0 0 1 13.5 3M4.4 15A8 8 0 0 0 17.9 18" /></>
          : <><path d="M9 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M13 8l4 4-4 4M8 12h13" /></>}
  </svg>;
}

const loginTime = new Intl.DateTimeFormat(undefined, {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

export function OwnerAccountSettings({ username }: { username: string }) {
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
    if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
    return result;
  }, []);

  const perform = useCallback(async (action: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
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

  const revoke = (sessionId: string) => perform(async () => {
    await request("sessions/revoke", { sessionId });
    if (sessionId === currentSessionId) {
      window.location.reload();
      return;
    }
    setSessions(items => items.filter(item => item.id !== sessionId));
    setStatus("已退出该登录");
  });

  const changePassword = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (password !== confirmation) {
      setError("两次新密码不一致");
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

  return <section className="owner-account-settings" aria-label="本机账号设置">
    <header className="settings-content-heading account-settings-heading">
      <div><h2>本机账号</h2><p>管理此 Pinory 的登录账号。云端账号和扩展凭据由各自功能管理。</p></div>
    </header>
    {error && <p role="alert" className="settings-save-error">{error}</p>}
    {status && <p role="status" className="settings-inline-status">{status}</p>}
    <section className="account-settings-group" aria-labelledby="account-identity-heading">
      <div className="account-settings-group-heading"><h3 id="account-identity-heading">账户信息</h3></div>
      <div className="account-identity">
        <span className="account-avatar"><AccountIcon kind="user" /></span>
        <dl className="account-identity-list"><div><dt>用户名</dt><dd>{username}</dd></div></dl>
        <Button type="button" variant="ghost" size="sm" className="account-logout" disabled={busy} onClick={() => void logout()}><AccountIcon kind="logout" />退出登录</Button>
      </div>
    </section>
    <section className="account-settings-group" aria-labelledby="account-sessions-heading">
      <div className="account-settings-group-heading">
        <div className="account-sessions-title"><h3 id="account-sessions-heading">登录设备</h3>{sessions.length > 0 && <span>{sessions.length} 条记录</span>}</div>
        <Button type="button" variant="ghost" size="sm" className="account-sessions-refresh" aria-label="刷新登录记录" title="刷新登录记录" disabled={busy} onClick={() => void loadSessions()}><AccountIcon kind="refresh" />刷新</Button>
      </div>
      <ul className={`account-session-list${sessions.length > 5 ? " account-session-list-scrollable" : ""}`} aria-label="登录记录">
        {sessions.map(session => <li key={session.id} className={session.id === currentSessionId ? "account-session-current" : undefined}>
          <span className="account-session-icon"><AccountIcon kind="device" /></span>
          <div className="account-session-info"><strong>{session.id === currentSessionId ? "当前设备" : "其他设备"}</strong><time dateTime={new Date(session.createdAt).toISOString()}>登录于 {loginTime.format(session.createdAt)}</time></div>
          <Button type="button" variant="ghost" size="sm" className="account-session-logout" disabled={busy} onClick={() => void revoke(session.id)}>
            {session.id === currentSessionId ? "退出当前登录" : "退出此登录"}
          </Button>
        </li>)}
        {!busy && !error && sessions.length === 0 && <li className="settings-empty-state">没有登录记录。</li>}
      </ul>
      {busy && sessions.length === 0 && <p className="settings-inline-status" role="status">正在读取登录记录…</p>}
    </section>
    <form className="account-settings-group account-password-form" onSubmit={changePassword}>
      <div className="account-settings-group-heading"><div><h3>修改密码</h3><p>修改后，所有设备都会退出登录。</p></div></div>
      <div className="account-password-fields">
        <label>当前密码 <Input className="h-[36px]" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} type="password" autoComplete="current-password" required /></label>
        <label><span className="account-password-label"><span>新密码</span><small>至少 {ownerPasswordMinLength} 个字符</small></span><Input className="h-[36px]" value={password} onChange={event => setPassword(event.target.value)} type="password" autoComplete="new-password" minLength={ownerPasswordMinLength} required /></label>
        <label>再次输入新密码 <Input className="h-[36px]" value={confirmation} onChange={event => setConfirmation(event.target.value)} type="password" autoComplete="new-password" minLength={ownerPasswordMinLength} required /></label>
      </div>
      <div className="account-password-actions"><span>修改后请使用新密码重新登录。</span><Button type="submit" size="sm" disabled={busy}>修改密码并退出</Button></div>
    </form>
  </section>;
}
