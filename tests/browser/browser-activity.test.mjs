import assert from "node:assert/strict";
import { test } from "node:test";
import { BrowserActivity, browserIdleMs } from "../../resources/apps/pinory-browser/lib/browser-activity.mjs";
import { RfbClientFilter } from "../../resources/apps/pinory-browser/lib/rfb-input-filter.mjs";

const flush = () => new Promise(resolve => setImmediate(resolve));
const trackedActivity = (expire, options = {}) => new BrowserActivity(expire, { now: () => Date.now(), ...options });

test("an early timer wakeup must rearm the remaining idle deadline", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  let wakeup, expired = 0;
  const delays = [];
  t.mock.method(globalThis, "setTimeout", (callback, delay) => {
    wakeup = callback; delays.push(delay); return { unref() {} };
  });
  t.mock.method(globalThis, "clearTimeout", () => {});
  const browser = {}, activity = new BrowserActivity(() => expired++, { now: () => Date.now() });
  activity.track(browser);
  t.mock.timers.tick(browserIdleMs - 1);
  wakeup(); await flush();
  assert.equal(expired, 0);
  assert.equal(delays.length, 2, "an early wakeup cannot lose the only cleanup timer");
  assert.equal(delays[1], 1);
  t.mock.timers.tick(1); wakeup(); await flush();
  assert.equal(expired, 1);
  activity.forget(browser);
});

test("idle browser expires after five minutes; passive reads do not keep it alive", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const expired = [], browser = {}, activity = trackedActivity(value => expired.push(value));
  assert.equal(browserIdleMs, 300000);
  activity.track(browser);
  for (let i = 0; i < 9; i++) {
    t.mock.timers.tick(30000);
    await activity.run(() => activity.observe(browser), { touch: false });
  }
  t.mock.timers.tick(29999); await flush(); assert.equal(expired.length, 0);
  t.mock.timers.tick(1); await flush(); assert.deepEqual(expired, [browser]);
});

test("a long workflow pins every browser it uses until completion, then starts idle time", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const expired = [], activity = trackedActivity(value => expired.push(value)), browsers = [{}, {}];
  let finish;
  const operation = activity.run(async () => {
    for (const browser of browsers) activity.observe(browser);
    await new Promise(resolve => { finish = resolve; });
  });
  t.mock.timers.tick(10 * browserIdleMs); await flush(); assert.equal(expired.length, 0);
  finish(); await operation;
  t.mock.timers.tick(browserIdleMs - 1); await flush(); assert.equal(expired.length, 0);
  t.mock.timers.tick(1); await flush(); assert.deepEqual(expired, browsers);
});

test("parallel reads and task failures release their leases, and human input renews only its browser", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const expired = [], activity = trackedActivity(value => expired.push(value)), a = {}, b = {};
  activity.track(a); activity.track(b);
  t.mock.timers.tick(60000);
  activity.touch(a);
  await assert.rejects(activity.run(async () => { activity.observe(b); throw new Error("fixture failure"); }, { touch: false }));
  t.mock.timers.tick(browserIdleMs - 60000); await flush(); assert.deepEqual(expired, [b]);
  t.mock.timers.tick(60000); await flush(); assert.deepEqual(expired, [b, a]);
});

test("downloads hold one process lease; disposing a browser cancels its deadline", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const expired = [], activity = trackedActivity(value => expired.push(value)), browser = {};
  const release = activity.retain(browser);
  t.mock.timers.tick(browserIdleMs * 3); await flush(); assert.equal(expired.length, 0);
  release(); release();
  activity.forget(browser);
  t.mock.timers.tick(browserIdleMs * 3); await flush(); assert.equal(expired.length, 0);
});

test("RFB screen polling and blocked input cannot renew browser lifetime", () => {
  let allowed = false, input = 0;
  const filter = new RfbClientFilter(() => allowed, () => input++);
  filter.feed(Buffer.from("RFB 003.008\n\x01\x00", "binary"));
  const poll = Buffer.alloc(10); poll[0] = 3;
  filter.feed(poll); assert.equal(input, 0);
  const key = Buffer.alloc(8); key[0] = 4;
  filter.feed(key); assert.equal(input, 0);
  allowed = true;
  filter.feed(key.subarray(0, 3)); assert.equal(input, 0);
  filter.feed(key.subarray(3)); assert.equal(input, 1);
});

test("new work wins a pending deadline, but cannot enter an already closing browser", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const browser = {}; let expired = 0, complete;
  const activity = trackedActivity(() => { expired++; return new Promise(resolve => { complete = resolve; }); });
  activity.track(browser);
  t.mock.timers.tick(browserIdleMs);
  const release = activity.retain(browser);
  await flush(); assert.equal(expired, 0, "work received before expiry takes ownership");
  release(); t.mock.timers.tick(browserIdleMs); await flush(); assert.equal(expired, 1);
  await assert.rejects(activity.run(() => activity.observe(browser)), { code: "BROWSER_SESSION_CLOSING" });
  complete(); activity.forget(browser);
});

test("wall clock corrections cannot postpone or accelerate the monotonic idle deadline", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  let wakeup;
  t.mock.method(globalThis, "setTimeout", callback => { wakeup = callback; return { unref() {} }; });
  t.mock.method(globalThis, "clearTimeout", () => {});
  let monotonic = 0, expired = 0;
  const activity = new BrowserActivity(() => expired++, { now: () => monotonic }), browser = {};
  activity.track(browser);
  t.mock.timers.setTime(1000 + 3600000);
  monotonic = 60000;
  await activity.run(() => activity.observe(browser), { touch: false });
  assert.equal(activity.snapshot(browser).idleForMs, 60000);
  wakeup(); await flush(); assert.equal(expired, 0);
  t.mock.timers.setTime(0);
  monotonic = browserIdleMs;
  wakeup(); await flush();
  assert.equal(expired, 1);
  activity.forget(browser);
});

test("expiry runs outside the request scope even if that request is still open", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  let finish, expired = 0;
  const browser = {}, activity = trackedActivity(() => {
    assert.equal(activity.scopes.getStore(), undefined);
    activity.observe(browser); expired++;
  });
  const operation = activity.run(async () => {
    // A background callback may create the deadline before the parent request
    // obtains a browser lease. Cleanup must not attempt to lease itself.
    activity.track(browser);
    await new Promise(resolve => { finish = resolve; });
  });
  t.mock.timers.tick(browserIdleMs); await flush();
  assert.equal(expired, 1);
  finish(); await operation; activity.forget(browser);
});
