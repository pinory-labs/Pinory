import { createElement, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ownerPasswordMinLength } from "../shared/identity";
import { readAuthStatus, type AuthStatus } from "./app/auth-status";
import { AuthBrand } from "./react/AuthBrand";
import { BootScreen } from "./react/BootScreen";
import { OwnerRecoveryHelp } from './react/OwnerRecoveryHelp';
import { OnlineOwnerSignIn, onlineSignInMessage } from "./react/OnlineOwnerSignIn";
import { useUiText, type InterfaceMessage } from "./app/interface-messages";
import { loadPublicInterfaceLanguage, refreshAccountInterfaceLanguage } from "./app/interface-language";

type BootState =
  | { type: "loading"; message: "checking" | "checkingAgain" }
  | { type: "error"; message: string }
  | { type: "login"; status: AuthStatus }
  | { type: "workspace"; status: AuthStatus; signedInOnEntry: boolean };

function managedSignInMessage(result: string | null): InterfaceMessage | undefined {
  switch (result) {
    case "not-assigned": return "managedNotAssigned";
    case "expired": return "signInExpired";
    case "denied": return "signInCancelled";
    case "failed": return "signInFailed";
    case "returned": return "signInCookie";
  }
}

export function AuthRoot({ recovery = false, render }: {
  recovery?: boolean;
  render: (status: AuthStatus, expireSession: (status: AuthStatus) => void, signedInOnEntry: boolean) => ReactNode;
}) {
  const text = useUiText();
  const [state, setState] = useState<BootState>({ type: "loading", message: "checking" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [onlineError, setOnlineError] = useState(() => onlineSignInMessage(new URLSearchParams(location.search).get("online")));
  const [managedResult, setManagedResult] = useState(() => new URLSearchParams(location.search).get("managed"));
  const managedError = managedSignInMessage(managedResult);
  const submitting = useRef(false);
  const expireSession = useCallback((status: AuthStatus) => {
    setState({ type: "login", status });
  }, []);
  const recoveryLoginUrl = (href: string) => recovery ? href + (href.includes("?") ? "&" : "?") + "recovery=1" : href;

  const initialize = async () => {
    setState({ type: "loading", message: "checking" });
    try {
      const status = await readAuthStatus({
        onRetry: () => setState({ type: "loading", message: "checkingAgain" }),
      });
      if (status.authenticated && (recovery || status.managedAccess?.restricted)) refreshAccountInterfaceLanguage();
      setState(!status.authenticated ? { type: "login", status } : { type: "workspace", status, signedInOnEntry: true });
    } catch (cause) {
      setState({ type: "error", message: cause instanceof Error ? cause.message : String(cause) });
    }
  };

  useEffect(() => {
    void initialize();
  }, []);
  useEffect(() => {
    if (state.type === "login") void loadPublicInterfaceLanguage();
  }, [state.type]);
  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.has("online")) {
      url.searchParams.delete("online");
      history.replaceState(history.state, "", url);
    }
  }, []);
  useEffect(() => {
    if (state.type === "workspace" && managedResult) {
      const url = new URL(location.href);
      url.searchParams.delete("managed");
      history.replaceState(history.state, "", url);
      setManagedResult(null);
    }
    // Keep failure results in the address bar so a refresh stays on the error page.
    if (state.type === "login" && state.status.loginMode === "managed" && state.status.externalLogin && !managedError) {
      location.replace(recoveryLoginUrl(state.status.externalLogin.url));
    }
  }, [state, managedResult, managedError]);

  if (state.type === "loading") {
    return createElement(BootScreen, { messageKey: state.message });
  }

  if (state.type === "error") {
    return createElement("section", { className: "auth-screen" },
      createElement("div", { className: "auth-card" },
        createElement(AuthBrand),
        createElement("p", { className: "auth-error", role: "alert" }, text("authReadFailed") + state.message),
        createElement("button", { className: "primary", type: "button", onClick: () => void initialize() }, text("retry")),
      ),
    );
  }

  if (state.type === "workspace") return render(state.status, expireSession, state.signedInOnEntry);

  if (state.status.loginMode === "managed") {
    const login = state.status.externalLogin;
    if (login && !managedError) return createElement(BootScreen, { messageKey: "authRedirect" });
    return createElement("section", { className: "auth-screen" },
      createElement("div", { className: "auth-card" },
        createElement("div", { className: "auth-head" },
          createElement(AuthBrand),
          createElement("span", null, login?.name ?? text("authSystem")),
        ),
        createElement("p", { className: "auth-error", role: "alert" }, text(managedError ?? "authUnavailable")),
        login ? createElement("a", { href: recoveryLoginUrl(login.url), className: "auth-login-link" }, text("signInAgain")) : null,
        managedResult === "not-assigned" && login
          ? createElement("a", { href: login.systemsUrl }, text("mySystems"))
          : null,
      ),
    );
  }
  const setup = !state.status.initialized;
  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    setBusy(true);
    setError("");
    setOnlineError(undefined);
    try {
      const response = await fetch(setup ? "/api/auth/setup" : "/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: String(data.get("username") ?? "").trim(),
          password: String(data.get("password") ?? ""),
          setupCode: String(data.get("setupCode") ?? "").trim() || undefined,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const result = await response.json().catch(() => ({})) as { error?: string };
      if(response.status===429 && response.headers.has('Retry-After'))throw new Error(text('ownerLoginCooldown',{seconds:response.headers.get('Retry-After')!}));
      if (!response.ok || result.error) throw new Error(result.error ?? `HTTP ${response.status}`);
      const status = await readAuthStatus();
      if (status.required && !status.authenticated) throw new Error(text("signInNoSession"));
      if (status.authenticated && (recovery || status.managedAccess?.restricted)) refreshAccountInterfaceLanguage();
      setState({ type: "workspace", status, signedInOnEntry: false });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return createElement("section", { className: "auth-screen" },
    createElement("form", { className: "auth-card", onSubmit: handleSubmit },
      createElement("div", { className: "auth-head" },
        createElement(AuthBrand),
        createElement("span", null, text(setup ? "setOwner" : "passwordSignIn")),
      ),
      createElement("label", null, text("username"), createElement("input", { name: "username", required: true, autoComplete: "username" })),
      createElement("label", null, text("password"),
        createElement("input", { name: "password", type: "password", required: true, minLength: setup ? ownerPasswordMinLength : undefined, autoComplete: setup ? "new-password" : "current-password" }),
      ),
      setup && state.status.setupCodeRequired
        ? createElement("label", null, text("setupCode"), createElement("input", { name: "setupCode", type: "password", autoComplete: "off" }))
        : null,
      error || onlineError ? createElement("p", { className: "auth-error", role: "alert" }, error || text(onlineError!)) : null,
      createElement("button", { className: "primary", type: "submit", disabled: busy }, text(busy ? "working" : setup ? "createOwner" : "signIn")),
      state.status.onlineLogin ? createElement(OnlineOwnerSignIn, { url: recoveryLoginUrl(state.status.onlineLogin.url) }) : null,
      !setup && createElement(OwnerRecoveryHelp),
    ),
  );
}
