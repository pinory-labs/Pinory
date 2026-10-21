import { applyDocumentTheme, readThemePreference } from "./app/theme-preference";

applyDocumentTheme(readThemePreference());

type AuthStatus = {
  required: boolean;
  authenticated: boolean;
  mode: "none" | "token" | "password";
  localBypass: boolean;
};

const rootElement = document.querySelector<HTMLElement>("#app");
if (!rootElement) throw new Error("Pinory app root is missing");
const root: HTMLElement = rootElement;

async function readAuthStatus(): Promise<AuthStatus> {
  const response = await fetch("/api/auth/status", { signal: AbortSignal.timeout(15_000), cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return await response.json() as AuthStatus;
}

function showLoading(message: string) {
  const screen = document.createElement("div");
  screen.className = "boot-screen";
  screen.setAttribute("role", "status");
  screen.setAttribute("aria-live", "polite");
  const title = document.createElement("strong");
  title.textContent = "Pinory｜元栖";
  const status = document.createElement("span");
  status.textContent = message;
  screen.append(title, status);
  root.replaceChildren(screen);
}

function showAuthError(message: string) {
  root.replaceChildren();
  const screen = document.createElement("section");
  screen.className = "auth-screen";
  const card = document.createElement("div");
  card.className = "auth-card";
  const title = document.createElement("strong");
  title.textContent = "Pinory｜元栖";
  const error = document.createElement("p");
  error.className = "auth-error";
  error.textContent = message;
  const retry = document.createElement("button");
  retry.className = "primary";
  retry.type = "button";
  retry.textContent = "重试连接";
  retry.addEventListener("click", () => { void initialize(); });
  card.append(title, error, retry);
  screen.append(card);
  root.append(screen);
}

function showLogin(status: AuthStatus) {
  root.replaceChildren();
  const screen = document.createElement("section");
  screen.className = "auth-screen";
  const form = document.createElement("form");
  form.className = "auth-card";
  const heading = document.createElement("div");
  heading.className = "auth-head";
  const title = document.createElement("strong");
  title.textContent = "Pinory｜元栖";
  const mode = document.createElement("span");
  mode.textContent = status.mode === "password" ? "账号密码登录" : "访问令牌登录";
  heading.append(title, mode);
  form.append(heading);

  let username: HTMLInputElement | undefined;
  if (status.mode === "password") {
    username = document.createElement("input");
    username.type = "text";
    username.autocomplete = "username";
    appendField(form, "账号", username);
  }
  const secret = document.createElement("input");
  secret.type = "password";
  secret.autocomplete = status.mode === "password" ? "current-password" : "off";
  appendField(form, status.mode === "password" ? "密码" : "Token", secret);

  const error = document.createElement("p");
  error.className = "auth-error";
  error.hidden = true;
  const submit = document.createElement("button");
  submit.className = "primary";
  submit.type = "submit";
  submit.textContent = "登录";
  form.append(error, submit);
  form.addEventListener("submit", event => {
    event.preventDefault();
    submit.disabled = true;
    submit.textContent = "登录中";
    error.hidden = true;
    void (async () => {
      try {
        const response = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(status.mode === "password"
            ? { username: username?.value.trim() ?? "", password: secret.value }
            : { token: secret.value.trim() }),
          signal: AbortSignal.timeout(15_000)
        });
        const result = await response.json().catch(() => ({})) as { error?: string };
        if (!response.ok || result.error) throw new Error(result.error ?? `HTTP ${response.status}`);
        const nextStatus = await readAuthStatus();
        if (nextStatus.required && !nextStatus.authenticated) throw new Error("登录未生效，请重试。");
        await mountApp(nextStatus);
      } catch (cause) {
        error.textContent = cause instanceof Error ? cause.message : String(cause);
        error.hidden = false;
        submit.disabled = false;
        submit.textContent = "登录";
      }
    })();
  });
  screen.append(form);
  root.append(screen);
}

function appendField(form: HTMLFormElement, labelText: string, input: HTMLInputElement) {
  const label = document.createElement("label");
  label.append(document.createTextNode(labelText), input);
  form.append(label);
}

async function mountApp(initialAuthStatus: AuthStatus) {
  showLoading("正在加载工作区...");
  try {
    const [{ createApp }, appModule] = await Promise.all([import("vue"), import("./App.vue")]);
    root.replaceChildren();
    createApp(appModule.default, { initialAuthStatus }).mount(root);
  } catch (error) {
    showAuthError(`应用加载失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

async function initialize() {
  showLoading("正在检查登录状态...");
  try {
    const status = await readAuthStatus();
    if (status.required && !status.authenticated) showLogin(status);
    else await mountApp(status);
  } catch (error) {
    showAuthError(`认证状态读取失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

void initialize();
