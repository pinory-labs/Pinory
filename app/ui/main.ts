import { createElement, lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ownerPasswordMinLength } from "../shared/identity";
import { readAuthStatus, type AuthStatus } from "./app/auth-status";
import { applyDocumentTheme, readThemePreference } from "./app/theme-preference";
import "./styles.css";

const ReactWorkspaceRoot = lazy(() => import("./react/ReactWorkspaceRoot").then(module => ({ default: module.ReactWorkspaceRoot })));

applyDocumentTheme(readThemePreference());

type BootState =
  | { type: "loading"; message: string }
  | { type: "error"; message: string }
  | { type: "login"; status: AuthStatus }
  | { type: "workspace"; status: AuthStatus };

function AuthRoot({ initialState }: { initialState?: BootState }) {
  const [state, setState] = useState<BootState>(initialState ?? { type: "loading", message: "正在检查登录状态..." });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const expireSession = useCallback((status: AuthStatus) => setState({ type: "login", status }), []);

  const initialize = async () => {
    setState({ type: "loading", message: "正在检查登录状态..." });
    try {
      const status = await readAuthStatus({
        onRetry: () => setState({ type: "loading", message: "连接较慢，正在重新检查登录状态..." }),
      });
      setState(status.required && !status.authenticated ? { type: "login", status } : { type: "workspace", status });
    } catch (cause) {
      setState({ type: "error", message: `认证状态读取失败：${cause instanceof Error ? cause.message : String(cause)}` });
    }
  };

  useEffect(() => {
    if (initialState) return;
    void initialize();
  }, []);

  if (state.type === "loading") {
    return createElement("div", { className: "boot-screen", role: "status", "aria-live": "polite" },
      createElement("strong", null, "Pinory｜元栖"),
      createElement("span", null, state.message),
    );
  }

  if (state.type === "error") {
    return createElement("section", { className: "auth-screen" },
      createElement("div", { className: "auth-card" },
        createElement("strong", null, "Pinory｜元栖"),
        createElement("p", { className: "auth-error", role: "alert" }, state.message),
        createElement("button", { className: "primary", type: "button", onClick: () => void initialize() }, "重试连接"),
      ),
    );
  }

  if (state.type === "workspace") return createElement(Suspense,
    { fallback: createElement("div", { className: "boot-screen", role: "status" }, "正在打开工作区…") },
    createElement(ReactWorkspaceRoot, { initialAuthStatus: state.status, onSessionExpired: expireSession }));

  const setup = !state.status.initialized;
  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    setBusy(true);
    setError("");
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
      if (!response.ok || result.error) throw new Error(result.error ?? `HTTP ${response.status}`);
      const status = await readAuthStatus();
      if (status.required && !status.authenticated) throw new Error("登录未生效，请重试。");
      setState({ type: "workspace", status });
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
        createElement("strong", null, "Pinory｜元栖"),
        createElement("span", null, setup ? "设置本机所有者" : "账号密码登录"),
      ),
      createElement("label", null, "账号", createElement("input", { name: "username", required: true, autoComplete: "username" })),
      createElement("label", null, "密码",
        createElement("input", { name: "password", type: "password", required: true, minLength: setup ? ownerPasswordMinLength : undefined, autoComplete: setup ? "new-password" : "current-password" }),
      ),
      setup && state.status.setupCodeRequired
        ? createElement("label", null, "初始化码（在 Pinory 所在机器获取）", createElement("input", { name: "setupCode", type: "password", autoComplete: "off" }))
        : null,
      error ? createElement("p", { className: "auth-error", role: "alert" }, error) : null,
      createElement("button", { className: "primary", type: "submit", disabled: busy }, busy ? "处理中" : setup ? "创建所有者" : "登录"),
    ),
  );
}

const root = document.querySelector<HTMLElement>("#app");
if (!root) throw new Error("Pinory app root is missing");

createRoot(root).render(createElement(AuthRoot));
