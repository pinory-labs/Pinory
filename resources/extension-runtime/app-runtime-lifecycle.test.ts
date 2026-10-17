import assert from "node:assert/strict";
import test from "node:test";
import { createAppRuntimeLifecycle, type AppRuntimeLifecycleContext } from "./app-runtime-lifecycle.ts";

const context = (patch: Partial<AppRuntimeLifecycleContext> = {}): AppRuntimeLifecycleContext => ({
  active: true, obscured: false, visible: true, browserFullscreen: false,
  viewport: { width: 390, height: 844, devicePixelRatio: 3, orientation: "portrait", safeArea: { top: 47, right: 0, bottom: 34, left: 0 } },
  ...patch,
});

test("runtime lifecycle reports ready, visibility changes, and background pause/resume", () => {
  const runtime = createAppRuntimeLifecycle(), events: string[] = [];
  runtime.on("ready", () => { events.push("ready"); });
  runtime.on("visibilitychange", event => { events.push(`visibility:${event.visible}`); });
  runtime.on("pause", event => { events.push(`pause:${event.reason}`); });
  runtime.on("resume", () => { events.push("resume"); });
  runtime.ready(context());
  runtime.update(context({ visible: false }));
  runtime.update(context());
  assert.deepEqual(events, ["ready", "visibility:false", "pause:background", "visibility:true", "resume"]);
});

test("covered mobile panels and inactive tabs pause while uncovered active Apps resume", () => {
  const runtime = createAppRuntimeLifecycle(), reasons: string[] = [], resumes: number[] = [];
  runtime.on("pause", event => { reasons.push(event.reason); });
  runtime.on("resume", event => { resumes.push(event.context.active === false ? 0 : 1); });
  runtime.ready(context());
  runtime.update(context({ obscured: true }));
  runtime.update(context());
  runtime.update(context({ active: false }));
  runtime.update(context({ active: true }));
  assert.deepEqual(reasons, ["covered", "inactive"]);
  assert.deepEqual(resumes, [1, 1]);
});

test("viewport and fullscreen changes notify independently, including orientation", () => {
  const runtime = createAppRuntimeLifecycle(), events: string[] = [];
  runtime.on("resize", event => { events.push(`resize:${event.viewport.width}x${event.viewport.height}`); });
  runtime.on("orientationchange", event => { events.push(`orientation:${event.orientation}`); });
  runtime.on("fullscreenchange", event => { events.push(`fullscreen:${event.active}`); });
  runtime.ready(context());
  runtime.update(context({ browserFullscreen: true, viewport: { width: 844, height: 390, devicePixelRatio: 3, orientation: "landscape", safeArea: { top: 0, right: 47, bottom: 0, left: 34 } } }));
  assert.deepEqual(events, ["resize:844x390", "orientation:landscape", "fullscreen:true"]);
});

test("host close and error events are awaitable; closed permanently releases listeners", async () => {
  const runtime = createAppRuntimeLifecycle(), events: string[] = [];
  runtime.on("closeRequested", async event => { await Promise.resolve(); events.push(`close:${event.reason}`); });
  runtime.on("error", event => { events.push(`error:${event.error}`); });
  runtime.on("closed", () => { events.push("closed"); });
  runtime.ready(context());
  await runtime.hostEvent({ type: "closeRequested", reason: "user" });
  runtime.fail(new Error("host failure"));
  await runtime.finish();
  runtime.fail(new Error("ignored after close"));
  assert.deepEqual(events, ["close:user", "error:host failure", "closed"]);
});
