import { useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { HostApprovalDialog } from "./HostApprovalDialog";
import type { PendingSecretRequest, SecretApprovalStatus } from "../app/secret-approval";
import { useTrustedUiText } from "../app/interface-messages";
import "./secret-approval-dialog.css";

type Scope = "once" | "task" | "project";

export type SecretApprovalDialogProps = {
  request: PendingSecretRequest;
  status: SecretApprovalStatus;
  pluginLabel: string;
  busy: boolean;
  error: string;
  dark: boolean;
  onApprove: (password: string, scope: Scope, automatic: boolean) => void;
  onDeny: () => void;
};

export function SecretApprovalDialog(props: SecretApprovalDialogProps) {
  const text = useTrustedUiText();
  const [password, setPassword] = useState("");
  const [scope, setScope] = useState<Scope>(props.request.kind === "use" && (props.request.permissionSource || props.request.credentialAction) ? "project" : "once");
  const [automatic, setAutomatic] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const denyButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const scopeId = useId();
  const unlockRequest = props.request.kind === "unlock" ? props.request : null;
  const useRequest = props.request.kind === "use" ? props.request : null;
  const action = useRequest?.credentialAction;

  useLayoutEffect(() => {
    if (!props.busy && props.error) (passwordInput.current ?? denyButton.current)?.focus();
  }, [props.busy, props.error]);

  const approve = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (props.busy || action && !props.status.supportsAutomation) return;
    const value = password;
    setPassword("");
    props.onApprove(value, scope, Boolean(useRequest && scope === "project" && props.status.supportsAutomation && (action || automatic)));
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

  const fieldsLabel = text(useRequest?.approvalFields.includes("username") && useRequest.approvalFields.includes("secret")
    ? "credentialFields" : useRequest?.field === "username" ? "accountField" : "secretField");

  return (
    <HostApprovalDialog credential label={text(action ? "approveQuery" : unlockRequest ? "unlockVault" : "useCredential")}>
      <form ref={form} className="secret-approval-dialog"
        aria-labelledby={titleId} aria-describedby={scopeId} onSubmit={approve} onKeyDown={handleKeyDown}>
        <h2 id={titleId}>{text(action ? "approveQuery" : unlockRequest ? "unlockVault" : "useCredential")}</h2>
        {unlockRequest
          ? <p>{text("vaultWaiting", { app: props.pluginLabel, vault: unlockRequest.label || text("providerVault", { name: unlockRequest.provider }) })}</p>
          : <p>{text("credentialWaiting", { app: action ? props.status.sourceAgentName || text("sourceAgent") : props.pluginLabel,
            credential: props.status.label || text("providerCredential", { name: useRequest?.secretRef.provider ?? "" }) })}</p>}
        {useRequest && <dl>
          <dt>{text("credential")}</dt><dd>{useRequest.secretRef.id}</dd>
          {action ? <>
            <dt>{text("credentialOperation")}</dt><dd>{action.name}</dd>
            <dt>{text("queryUrl")}</dt><dd>{action.url}</dd>
            <dt>{text("allowedResult")}</dt><dd>{action.publicResult
              ? `${action.publicResult.field}: ${action.publicResult.values.join(", ")}` : text("queryStatusOnly")}</dd>
          </> : <>
            {useRequest.origin && <><dt>{text("targetSite")}</dt><dd>{useRequest.origin}</dd></>}
            <dt>{text("operation")}</dt><dd>{useRequest.action === "browser_type" ? text("browserTyping") : useRequest.action}</dd>
            <dt>{text("allowedFields")}</dt><dd>{useRequest.approvalFields.includes("secret") ? text("plaintextField", { name: fieldsLabel }) : fieldsLabel}</dd>
          </>}
        </dl>}
        <p id={scopeId} className="secret-approval-hint">
          {text(action ? props.status.supportsAutomation ? "queryApprovedHint" : "unsupportedCredentialAutomation"
            : unlockRequest ? "vaultUnlockHint" : scope === "once" ? "useCredentialOnce" : "rememberCredential")}
        </p>
        {props.status.requiresUnlock && <label className="secret-approval-password" htmlFor="secret-approval-password">
          {text("masterPassword")}
          <input ref={passwordInput} data-approval-initial-focus id="secret-approval-password" value={password} onChange={event => setPassword(event.target.value)}
            type="password" autoComplete="off" required disabled={props.busy} />
          <span className="secret-approval-hint">{text(unlockRequest ? "unlockHere" : "authorizeHere")}</span>
        </label>}
        {useRequest && !action && props.status.supportsAutomation && <label className="secret-approval-automation">
          <input type="checkbox" checked={automatic && scope === "project"} disabled={props.busy}
            onChange={event => { setAutomatic(event.target.checked); if (event.target.checked) setScope("project"); }} />
          {text("allowCredentialAutomation")}
          <span className="secret-approval-hint">{text("credentialAutomationHint")}</span>
        </label>}
        {props.error && <p role="alert" className="secret-approval-error">{props.error}</p>}
        <div className="secret-approval-actions">
          {useRequest && !action && <select value={scope} aria-label={text("credentialScope")} disabled={props.busy}
            onChange={event => { const next = event.target.value as Scope; setScope(next); if (next !== "project") setAutomatic(false); }}>
            <option value="once">{text("onlyOnce")}</option>
            {useRequest.taskId && <option value="task">{text("rememberTask")}</option>}
            <option value="project">{text("rememberProject")}</option>
          </select>}
          <button ref={denyButton} data-approval-initial-focus type="button" disabled={props.busy} onClick={props.onDeny}>
            {text(unlockRequest ? "cancel" : "deny")}
          </button>
          <button type="submit" disabled={props.busy || Boolean(action && !props.status.supportsAutomation)} className="primary">
            {text(props.busy ? "workingApproval" : action ? "allowAutomation" : unlockRequest ? "unlockContinue" : props.status.requiresUnlock ? "unlockAllow" : "allow")}
          </button>
        </div>
      </form>
    </HostApprovalDialog>
  );
}
