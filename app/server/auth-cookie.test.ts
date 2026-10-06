import assert from "node:assert/strict";
import test from "node:test";
import { authCookieMaxAgeSeconds, authCookieName, clearAuthCookie, clearAuthCookies, createAuthCookie, parseCookies, readAuthCookie } from "./auth-cookie.ts";

test("login cookies persist for 30 days across browser restarts", () => {
  const now = Date.parse("2026-09-30T00:00:00Z");
  const cookie = createAuthCookie("password:user:signature", now);
  assert.equal(authCookieMaxAgeSeconds, 2_592_000);
  assert.match(cookie, /; Max-Age=2592000(?:;|$)/);
  assert.match(cookie, /; Expires=Fri, 30 Oct 2026 00:00:00 GMT$/);
  assert.match(cookie, /; Path=\//);
  assert.match(cookie, /; HttpOnly;/);
  assert.match(cookie, /; SameSite=Lax;/);
  assert.equal(parseCookies(cookie.split(";")[0])[authCookieName], "password:user:signature");
});

test("renewal extends the lifetime without changing existing credentials", () => {
  const now = Date.parse("2026-09-30T00:00:00Z");
  const original = createAuthCookie("token:test-token", now);
  const renewed = createAuthCookie("token:test-token", now + 86_400_000);
  assert.equal(original.split(";")[0], renewed.split(";")[0]);
  assert.match(renewed, /; Expires=Sat, 31 Oct 2026 00:00:00 GMT$/);
});

test("logout clears the persistent cookie at the same name and path", () => {
  const cleared = clearAuthCookie();
  assert.ok(cleared.startsWith(`${authCookieName}=`));
  assert.match(cleared, /; Path=\//);
  assert.match(cleared, /; Max-Age=0;/);
  assert.match(cleared, /; Expires=Thu, 01 Jan 1970 00:00:00 GMT$/);
});

test("malformed unrelated cookies do not prevent authentication", () => {
  const parsed = parseCookies("broken=%E0%A4%A; piagentui_auth=token%3Atest-token; no-value");
  assert.equal(readAuthCookie("piagentui_auth=token%3Atest-token"), "token:test-token");
  assert.equal(parsed.broken, undefined);
  assert.equal(parseCookies("piagentui_auth=%")[authCookieName], undefined);
});

test("brand migration prefers the new cookie and logout clears both names", () => {
  assert.equal(readAuthCookie("pinory_auth=new; piagentui_auth=old"), "new");
  assert.equal(readAuthCookie("pinory_auth=; piagentui_auth=old"), "");
  assert.equal(clearAuthCookies().length, 2);
  assert.match(clearAuthCookies()[1], /^piagentui_auth=;.*Max-Age=0/);
});
