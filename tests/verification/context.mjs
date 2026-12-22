import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { ensureRuntimeLayout, resolveRuntimeLayout, runtimeEnvironment } from "../../resources/extension-runtime/runtime-environment.mjs";

const installation = resolve(import.meta.dirname, "../..");
let reportDirectory;

// Component fixtures may be on a different drive from the host checkout.
export const hostFixtureResolve = {
  alias: Object.fromEntries(["react", "react-dom"].map(name =>
    [name, join(installation, "node_modules", name).replaceAll("\\", "/")])),
};

export function verificationBrowserExecutable(env = process.env) {
  const configured = env.PINORY_BROWSER_TEST_EXECUTABLE
    ?? env.PINORY_BROWSER_QA_EXECUTABLE
    ?? env.PINORY_TEST_BROWSER_PATH
    ?? env.PINORY_TEST_CHROME
    ?? env.PINORY_CHROME_PATH;
  if (configured) return configured;
  const candidates = process.platform === "win32"
    ? ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"]
    : process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
      : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"];
  return candidates.find(existsSync);
}

export function verificationBrowserLaunchOptions(viewport, env = process.env) {
  const executablePath = verificationBrowserExecutable(env);
  // External Chrome may be newer than Playwright. Size its actual window too:
  // viewport emulation alone can leave OOPIF mouse hit testing clipped to the
  // default headless window, even while layout and screenshots use the viewport.
  return { headless: true, ...(executablePath ? { executablePath } : {}),
    args: [`--window-size=${viewport.width},${viewport.height}`] };
}

export async function resizeVerificationWindow(page, viewport) {
  // Keep Chromium's hit-test area aligned with the emulated viewport for sandboxed frames.
  const cdp = await page.context().newCDPSession(page);
  try {
    const { windowId } = await cdp.send("Browser.getWindowForTarget");
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: viewport });
  } finally { await cdp.detach(); }
  await page.setViewportSize(viewport);
}

export function verificationTemp() {
  const layout = resolveRuntimeLayout(installation);
  const directory = join(layout.runtimeHome, "Temp");
  mkdirSync(directory, { recursive: true });
  return directory;
}
export function verificationReport(...parts) {
  if (!reportDirectory) {
    reportDirectory = mkdtempSync(join(verificationTemp(), "pinory-verification-"));
    const directory = reportDirectory;
    process.once("exit", () => {
      try { rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
      catch (error) { console.warn(`Could not remove verification temporary directory ${directory}: ${error.message}`); }
    });
  }
  return join(reportDirectory, ...parts);
}
export function isolatedEnvironment(directory, env = process.env) {
  const layout = resolveRuntimeLayout(installation, { ...env, PINORY_HOME: join(directory, "home"),
    PINORY_RUNTIME_HOME: join(directory, "runtime-home"), PINORY_CACHE_DIR: join(directory, "cache") });
  ensureRuntimeLayout(layout);
  return runtimeEnvironment(layout, env);
}

export async function grantProjectManagementScope(origin, fetch = globalThis.fetch) {
  const bootstrapResponse = await fetch(new URL("/api/bootstrap", origin));
  const bootstrap = await bootstrapResponse.json();
  if (!bootstrapResponse.ok || !bootstrap.projects?.[0]?.id) throw new Error("Could not load the permission project for verification");
  const projectId = bootstrap.projects[0].id;
  const settingsResponse = await fetch(new URL("/api/project-runtime-settings", origin), {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId, executionMode: "host-unrestricted" })
  });
  if (!settingsResponse.ok) throw new Error(`Could not prepare project management scope: ${await settingsResponse.text()}`);
  return projectId;
}
