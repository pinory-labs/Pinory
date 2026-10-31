import assert from "node:assert/strict";
import test from "node:test";
import { createSettingsPageNavigation } from "./settings-page-navigation.ts";
import { createMobileAppNavigation } from "./mobile-app-navigation.ts";

class FakeHistory {
  entries: Record<string, unknown>[] = [{ unrelated: "keep" }];
  index = 0;
  get state() { return this.entries[this.index]; }
  pushState(state: Record<string, unknown>) { this.entries.splice(++this.index); this.entries.push(state); }
  replaceState(state: Record<string, unknown>) { this.entries[this.index] = state; }
  back() { this.index--; }
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test("settings switches reuse one entry and explicit close preserves App history without traversing it", () => {
  const history = new FakeHistory();
  history.replaceState({ unrelated: "keep", __pinoryMobileImmersive: "files" });
  const navigation = createSettingsPageNavigation({ history, isOpen: () => true, requestClose: async () => {} });
  navigation.open("settings"); navigation.open("modelManager"); navigation.open("skillManager");
  assert.equal(history.entries.length, 2);
  navigation.close();
  assert.equal(history.index, 1);
  assert.deepEqual(history.state, { unrelated: "keep", __pinoryMobileImmersive: "files" });
});

test("cancelled back rearms settings navigation; accepting the next back returns to the workspace", async () => {
  const history = new FakeHistory();
  let open = true, discard = false, closes = 0;
  const navigation = createSettingsPageNavigation({ history, isOpen: () => open, requestClose: async () => { closes++; if (discard) open = false; } });
  navigation.open("settings");
  history.back(); assert.equal(navigation.handlePopState(), true); await tick();
  assert.equal(open, true); assert.equal(history.index, 1);
  discard = true;
  history.back(); assert.equal(navigation.handlePopState(), true); await tick();
  assert.equal(open, false); assert.equal(history.state?.__pinorySettingsPage, undefined); assert.equal(closes, 2);
  assert.equal(navigation.handlePopState(), false);
});

test("back from settings leaves the underlying immersive App open for its own back navigation", async () => {
  const history = new FakeHistory();
  let open = true, immersive = true, workspaceReturns = 0;
  const app = createMobileAppNavigation({ history, current: () => ({ immersive, appKey: "files", menuOpen: false, overlayOpen: false, browserFullscreen: false }),
    closeMenu() {}, closeOverlay: () => false, exitBrowserFullscreen: async () => {}, returnToWorkspace: () => { immersive = false; workspaceReturns++; } });
  app.sync();
  const settings = createSettingsPageNavigation({ history, isOpen: () => open, requestClose: async () => { open = false; } });
  settings.open("settings");
  history.back();
  if (!settings.handlePopState()) app.handlePopState();
  await tick();
  assert.equal(open, false); assert.equal(immersive, true); assert.equal(workspaceReturns, 0);
  history.back();
  if (!settings.handlePopState()) app.handlePopState();
  assert.equal(workspaceReturns, 1);
});

test("refresh removes only a stale settings marker", () => {
  const history = new FakeHistory();
  history.replaceState({ unrelated: "keep", __pinorySettingsPage: "settings" });
  createSettingsPageNavigation({ history, isOpen: () => false, requestClose: async () => {} });
  assert.deepEqual(history.state, { unrelated: "keep" });
});

test("repeated back gestures while confirmation is pending keep a guard entry", async () => {
  const history = new FakeHistory();
  let finish!: () => void, closes = 0;
  const navigation = createSettingsPageNavigation({ history, isOpen: () => true, requestClose: () => {
    closes++; return new Promise<void>(resolve => { finish = resolve; });
  } });
  navigation.open("modelManager");
  history.back(); navigation.handlePopState();
  history.back(); navigation.handlePopState();
  assert.equal(closes, 1); assert.equal(history.index, 1);
  assert.equal(history.state?.__pinorySettingsPage, "modelManager");
  finish(); await tick();
  assert.equal(history.state?.__pinorySettingsPage, "modelManager");
});
