import assert from "node:assert/strict";
import test from "node:test";
import { createMobileAppNavigation, type MobileAppNavigationState } from "./mobile-app-navigation.ts";

class FakeHistory {
  entries: Array<{ state: unknown }> = [{ state: null }];
  index = 0;
  popstate?: () => void;
  get state() { return this.entries[this.index]?.state; }
  pushState(state: unknown) { this.entries.splice(this.index + 1); this.entries.push({ state }); this.index += 1; }
  replaceState(state: unknown) { this.entries[this.index] = { state }; }
  back() {
    if (!this.index) return;
    this.index -= 1;
    queueMicrotask(() => this.popstate?.());
  }
}

function setup() {
  const history = new FakeHistory();
  const state: MobileAppNavigationState = { immersive: false, menuOpen: false, overlayOpen: false, browserFullscreen: false };
  const actions: string[] = [];
  const navigation = createMobileAppNavigation({
    history: history as unknown as History,
    current: () => state,
    closeMenu: () => { state.menuOpen = false; actions.push("menu"); },
    closeOverlay: () => { state.overlayOpen = false; actions.push("overlay"); return true; },
    exitBrowserFullscreen: async () => { state.browserFullscreen = false; actions.push("browser-fullscreen"); },
    returnToWorkspace: () => { state.immersive = false; actions.push("workspace"); },
  });
  history.popstate = () => { navigation.handlePopState(); navigation.sync(); };
  return { history, state, actions, navigation };
}

test("mobile immersive back closes menu, overlay, browser fullscreen, then returns to workspace", async () => {
  const { history, state, actions, navigation } = setup();
  state.immersive = true; state.appKey = "files"; navigation.sync();
  assert.equal(history.entries.length, 2);
  state.menuOpen = true; navigation.sync();
  history.back(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(actions, ["menu"]);
  assert.equal(state.immersive, true);

  state.overlayOpen = true; navigation.sync();
  history.back(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(actions, ["menu", "overlay"]);
  assert.equal(state.immersive, true);

  state.browserFullscreen = true; navigation.sync();
  history.back(); await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(actions, ["menu", "overlay", "browser-fullscreen"]);
  assert.equal(state.immersive, true);

  history.back(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.immersive, false);
  assert.deepEqual(actions, ["menu", "overlay", "browser-fullscreen", "workspace"]);
});

test("switching immersive Apps reuses one back entry and explicit workspace exit removes it", async () => {
  const { history, state, navigation } = setup();
  state.immersive = true; state.appKey = "files"; navigation.sync();
  state.appKey = "tasks"; navigation.sync();
  assert.equal(history.entries.length, 2);
  assert.equal((history.state as Record<string, unknown>).__pinoryMobileImmersive, "tasks");

  state.immersive = false; navigation.sync();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(history.entries.length, 2);
  assert.equal(history.index, 0);
  assert.equal(state.immersive, false);
});

test("explicit workspace exit consumes the synthetic entry without traversing history", () => {
  const { history, state, navigation } = setup();
  state.immersive = true; state.appKey = "files"; navigation.sync();
  assert.equal(history.entries.length, 2);

  navigation.leaveToWorkspace();
  state.immersive = false;
  navigation.sync();

  assert.equal(history.entries.length, 2);
  assert.equal(history.index, 1);
  assert.equal((history.state as Record<string, unknown>).__pinoryMobileImmersive, undefined);
});

test("refresh clears a stale immersive history marker without traversing browser history", () => {
  const history = new FakeHistory();
  history.entries[0]!.state = { __pinoryMobileImmersive: "files", route: "workspace" };
  const state: MobileAppNavigationState = { immersive: false, menuOpen: false, overlayOpen: false, browserFullscreen: false };
  const navigation = createMobileAppNavigation({
    history: history as unknown as History,
    current: () => state,
    closeMenu: () => {},
    closeOverlay: () => false,
    exitBrowserFullscreen: async () => {},
    returnToWorkspace: () => {},
  });

  assert.deepEqual(history.state, { route: "workspace" });
  assert.equal(history.entries.length, 1);
  assert.equal(history.index, 0);
  navigation.dispose();
  assert.equal(history.index, 0);
});
