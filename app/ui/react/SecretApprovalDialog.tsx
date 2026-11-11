import { useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { PendingSecretRequest, SecretApprovalStatus } from "../app/secret-approval";
import "./secret-approval-dialog.css";

type Scope = "once" | "task" | "project";

export type SecretApprovalDialogProps = {
  request: PendingSecretRequest;
  status: SecretApprovalStatus;
  pluginLabel: string;
  busy: boolean;
  error: string;
  dark: boolean;
  onApprove: (password: string, scope: Scope) => void;
  onDeny: () => void;
};

export function SecretApprovalDialog(props: SecretApprovalDialogProps) {
  const [password, setPassword] = useState("");
  const [scope, setScope] = useState<Scope>(props.request.kind === "use" && props.request.permissionSource ? "project" : "once");
  const form = useRef<HTMLFormElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const denyButton = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const scopeId = useId();
  const unlockRequest = props.request.kind === "unlock" ? props.request : null;
  const useRequest = props.request.kind === "use" ? props.request : null;

  useLayoutEffect(() => {
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    (passwordInput.current ?? denyButton.current)?.focus();
    return () => {
      if (previousFocus.current?.isConnected) previousFocus.current.focus();
    };
  }, []);

  useLayoutEffect(() => {
    if (!props.busy && props.error) (passwordInput.current ?? denyButton.current)?.focus();
  }, [props.busy, props.error]);

  const approve = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (props.busy) return;
    const value = password;
    setPassword("");
    props.onApprove(value, scope);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!props.busy) props.onDeny();
      return;
    }
    if (event.key !== "Tab") return;
    const elements = [...(form.current?.querySelectorAll<HTMLElement>("input:not(:disabled), select:not(:disabled), button:not(:disabled)") ?? [])];
    const first = elements[0];
    const last = elements.at(-1);
    if (!first) {
      event.preventDefault();
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const fieldsLabel = useRequest?.approvalFields.includes("username") && useRequest.approvalFields.includes("secret")
    ? "账号和秘密值" : useRequest?.field === "username" ? "账号" : "秘密值";
  const scopeHint = scope === "once" ? "仅允许本次凭据请求。"
    : "记住此来源使用这个账号、字段和用途的授权；更换账号、目标网站或用途会再次确认。";

  return createPortal(
    <div className={`secret-approval-backdrop${props.dark ? " dark" : ""}`}>
      <form ref={form} className="secret-approval-dialog" role="dialog" aria-modal="true"
        aria-labelledby={titleId} aria-describedby={scopeId} onSubmit={approve} onKeyDown={handleKeyDown}>
        <h2 id={titleId}>{unlockRequest ? "解锁凭据保险库" : "使用凭据"}</h2>
        {unlockRequest
          ? <p><strong>{props.pluginLabel}</strong> 正在等待 <strong>{unlockRequest.label || `${unlockRequest.provider} 凭据保险库`}</strong> 解锁。</p>
          : <p><strong>{props.pluginLabel}</strong> 请求使用 <strong>{props.status.label || `${useRequest?.secretRef.provider} 凭据`}</strong>。</p>}
        {useRequest && <dl>
          <dt>凭据</dt><dd>{useRequest.secretRef.id}</dd>
          {useRequest.origin && <><dt>目标网站</dt><dd>{useRequest.origin}</dd></>}
          <dt>操作</dt><dd>{useRequest.action === "browser_type" ? "浏览器输入" : useRequest.action}</dd>
          <dt>允许字段</dt><dd>{fieldsLabel}{useRequest.approvalFields.includes("secret") ? "（明文交给此扩展）" : ""}</dd>
        </dl>}
        <p id={scopeId} className="secret-approval-hint">
          {unlockRequest
            ? "解锁后自动继续当前操作。主密码不会发送给 Agent；解锁不会新增任何权限授权。"
            : <>{scopeHint} 凭据库解锁、运行身份和声明范围仍生效。</>}
        </p>
        {props.status.requiresUnlock && <label className="secret-approval-password" htmlFor="secret-approval-password">
          保险库主密码
          <input ref={passwordInput} id="secret-approval-password" value={password} onChange={event => setPassword(event.target.value)}
            type="password" autoComplete="off" required disabled={props.busy} />
          <span className="secret-approval-hint">{unlockRequest ? "仅解锁所需保险库，无需前往设置页。" : "输入后直接解锁并授权，无需前往凭据设置页。"}</span>
        </label>}
        {props.error && <p role="alert" className="secret-approval-error">{props.error}</p>}
        <div className="secret-approval-actions">
          {useRequest && <select value={scope} aria-label="凭据授权范围" disabled={props.busy}
            onChange={event => setScope(event.target.value as Scope)}>
            <option value="once">仅这一次</option>
            {useRequest.taskId && <option value="task">这个任务记住</option>}
            <option value="project">这个项目记住</option>
          </select>}
          <button ref={denyButton} type="button" disabled={props.busy} onClick={props.onDeny}>
            {unlockRequest ? "取消" : "拒绝"}
          </button>
          <button type="submit" disabled={props.busy} className="primary">
            {props.busy ? "处理中…" : unlockRequest ? "解锁并继续" : props.status.requiresUnlock ? "解锁并允许" : "允许"}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
