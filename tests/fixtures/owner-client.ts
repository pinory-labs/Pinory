/** Tests use the real setup/login endpoints, never a production authentication bypass. */
export async function ownerClient(origin: string, rawFetch: typeof fetch = globalThis.fetch, mode: "setup" | "login" = "setup"): Promise<typeof fetch> {
  const response = await rawFetch(origin + "/api/auth/" + mode, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "test-owner", password: "temporary test password" }) });
  if (!response.ok) throw new Error(`Test owner ${mode} failed: ${response.status} ${await response.text()}`);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error(`Owner ${mode} did not issue a session`);
  return (input, init = {}) => {
    const headers = new Headers(init.headers); headers.set("cookie", cookie);
    return rawFetch(input, { ...init, headers });
  };
}
