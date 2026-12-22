import assert from "node:assert/strict";
import { test } from "node:test";
import { readAuthStatus } from "./auth-status.ts";

const authenticated = { required: true, authenticated: true, initialized: true, setupCodeRequired: false,
  user: { userId: "owner" }, session: { id: "verified-session" } };

function pendingUntilAborted(init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
  });
}

test("existing login is checked once using the current cookie and no cached response", async t => {
  const request = t.mock.method(globalThis, "fetch", async () => Response.json(authenticated));
  assert.deepEqual(await readAuthStatus(), authenticated);
  assert.equal(request.mock.callCount(), 1);
  const [url, init] = request.mock.calls[0]!.arguments as [string, RequestInit];
  assert.equal(url, "/api/auth/status");
  assert.equal(init.cache, "no-store");
  assert.equal(init.credentials, "same-origin");
});

test("an expired session immediately returns to login without retries", async t => {
  const expired = { ...authenticated, authenticated: false };
  const request = t.mock.method(globalThis, "fetch", async () => Response.json(expired));
  assert.deepEqual(await readAuthStatus(), expired);
  assert.equal(request.mock.callCount(), 1);
});

test("a temporary connection failure gets one fresh status request", async t => {
  let calls = 0, retries = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++calls === 1) throw new TypeError("Failed to fetch");
    return Response.json(authenticated);
  });
  assert.deepEqual(await readAuthStatus({ onRetry: () => retries++ }), authenticated);
  assert.equal(calls, 2);
  assert.equal(retries, 1);
});

test("a stalled first request is aborted before a successful retry", async t => {
  let calls = 0;
  let firstSignal: AbortSignal | null | undefined;
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    if (++calls === 1) {
      firstSignal = init?.signal;
      return pendingUntilAborted(init);
    }
    assert.equal(firstSignal?.aborted, true);
    return Response.json(authenticated);
  });
  assert.deepEqual(await readAuthStatus({ timeoutMs: 5 }), authenticated);
  assert.equal(calls, 2);
});

test("persistent timeouts stop after two attempts without granting access", async t => {
  const request = t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => pendingUntilAborted(init));
  await assert.rejects(readAuthStatus({ timeoutMs: 5 }), /timed out/);
  assert.equal(request.mock.callCount(), 2);
});

test("a temporary server failure can recover on the second request", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => ++calls === 1
    ? new Response("Unavailable", { status: 503 }) : Response.json(authenticated));
  assert.deepEqual(await readAuthStatus(), authenticated);
  assert.equal(calls, 2);
});

test("a forbidden response is not retried or treated as a login", async t => {
  const request = t.mock.method(globalThis, "fetch", async () => new Response("Forbidden", { status: 403 }));
  await assert.rejects(readAuthStatus(), /HTTP 403/);
  assert.equal(request.mock.callCount(), 1);
});

test("an incomplete status cannot authorize the workspace", async t => {
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ authenticated: true }));
  await assert.rejects(readAuthStatus(), /invalid sign-in status/);
  assert.equal(request.mock.callCount(), 1);
});

test("a signed-in flag alone cannot authorize recovery for a user or session", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ ...authenticated, session: undefined }));
  await assert.rejects(readAuthStatus(), /invalid sign-in status/);
});
