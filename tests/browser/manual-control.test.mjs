import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pi-browser-control-"));
process.env.PINORY_AGENT_DIR = join(root, "userdata", ".pi");
process.env.PINORY_PROJECT_DIR = root;
const control = await import(`../../resources/extensions/pinory-browser/lib/manual-control.mjs?control=${Date.now()}`);

test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test("manual control lease blocks Agent input and enforces ownership", () => {
  const lease = control.acquireManualControl("browser-a", "panel-a", 1000);
  assert.equal(lease.active, true);
  assert.equal(lease.heldByCurrentPanel, true);
  assert.equal(control.manualControlStatus("browser-a", "panel-b", 1100).heldByCurrentPanel, false);
  assert.throws(() => control.noteAgentBrowserInput("browser-a", 1200), /manual browser control is active/);
  assert.throws(() => control.releaseManualControl("browser-a", "panel-b", { now: 1200 }), /belongs to another panel/);
  assert.equal(control.renewManualControl("browser-a", "panel-a", 2000).active, true);
  assert.equal(control.releaseManualControl("browser-a", "panel-a", { now: 2100, targetId: "AABBCCDDEEFF0011" }).active, false);
  assert.deepEqual(control.readControlHandoff("browser-a"), { targetId: "AABBCCDDEEFF0011" });
  control.clearControlHandoff("browser-a");
  assert.equal(control.readControlHandoff("browser-a"), null);
});

test("manual takeover waits for a bounded Agent quiet window", () => {
  control.noteAgentBrowserInput("browser-b", 5000);
  assert.throws(() => control.acquireManualControl("browser-b", "panel-a", 6000), /Agent browser input is still active/);
  assert.equal(control.acquireManualControl("browser-b", "panel-a", 6501).active, true);
});

test("expired manual control leases do not block Agent input", () => {
  control.acquireManualControl("browser-c", "panel-a", 10000);
  assert.equal(control.manualControlStatus("browser-c", "panel-a", 100001).active, false);
  assert.doesNotThrow(() => control.noteAgentBrowserInput("browser-c", 100001));
});

test("mutation classification covers browser input and navigation only", () => {
  assert.equal(control.isAgentMutationMethod("Input.dispatchMouseEvent"), true);
  assert.equal(control.isAgentMutationMethod("Page.navigate"), true);
  assert.equal(control.isAgentMutationMethod("DOM.setFileInputFiles"), true);
  assert.equal(control.isAgentMutationMethod("Page.captureScreenshot"), false);
  assert.equal(control.isAgentMutationMethod("Runtime.evaluate"), false);
});
