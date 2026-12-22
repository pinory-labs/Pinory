import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Use the shipped repository so this also runs in a release without TS source.
export async function provisionProjects(home, projects, runtime = resolve(import.meta.dirname, "../..")) {
  const { openControlPlane } = await import(pathToFileURL(join(runtime, "build/server/control-plane.js")).href);
  const plane = openControlPlane(join(home, ".pi/pinory/control.sqlite"));
  try {
    plane.database.transaction(() => {
      for (const project of [...projects].reverse()) plane.projects.create(project);
      plane.database.sql.exec("INSERT INTO metadata VALUES ('projects_initialized','1')");
    });
  } finally { plane.database.close(); }
}

export async function ownerClient(origin, rawFetch = globalThis.fetch, setupCode) {
  const response = await rawFetch(origin + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "test-owner", password: "temporary test password", setupCode }) });
  if (!response.ok) throw new Error(`Test owner setup failed: ${response.status} ${await response.text()}`);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error("Test owner setup did not issue a session");
  const authenticated = (input, init = {}) => {
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init.headers).forEach((value, name) => headers.set(name, value));
    headers.set("cookie", cookie);
    return rawFetch(input, { ...init, headers });
  };
  authenticated.cookie = cookie;
  authenticated.addBrowserSession = context => {
    const split = cookie.indexOf("=");
    return context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: origin, httpOnly: true, sameSite: "Lax" }]);
  };
  return authenticated;
}

export async function saveVerificationLanguage(origin, authenticatedFetch, preference = "zh-CN") {
  const response = await authenticatedFetch(origin + "/api/interface-preference", {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ scope: "global", preference }),
  });
  if (!response.ok) throw new Error(`Setting verification language failed: ${response.status} ${await response.text()}`);
}
