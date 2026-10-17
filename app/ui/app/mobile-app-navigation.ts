export type MobileAppNavigationState = {
  immersive: boolean;
  appKey?: string;
  menuOpen: boolean;
  overlayOpen: boolean;
  browserFullscreen: boolean;
};

type HistoryAdapter = Pick<History, "state" | "pushState" | "replaceState" | "back">;

export function createMobileAppNavigation(options: {
  history: HistoryAdapter;
  current: () => MobileAppNavigationState;
  closeMenu: () => void;
  closeOverlay: () => boolean;
  exitBrowserFullscreen: () => Promise<void>;
  returnToWorkspace: () => void;
}) {
  const stateKey = "__pinoryMobileImmersive";
  let active = false;
  let backPending = false;

  function readHistoryState(): Record<string, unknown> {
    return options.history.state && typeof options.history.state === "object"
      ? { ...options.history.state as Record<string, unknown> }
      : {};
  }

  function pushEntry(appKey: string | undefined) {
    if (!appKey) return;
    try {
      const url = typeof location === "undefined" ? "" : location.href;
      options.history.pushState({ ...readHistoryState(), [stateKey]: appKey }, "", url);
      active = true;
    } catch { /* Embedded webviews may block History API updates. */ }
  }

  function sync() {
    const current = options.current();
    if (current.immersive) {
      if (backPending) return;
      if (!active) {
        pushEntry(current.appKey);
        return;
      }
      try { options.history.replaceState({ ...readHistoryState(), [stateKey]: current.appKey }, "", typeof location === "undefined" ? "" : location.href); }
      catch { /* Keep the existing back behavior if state replacement is unavailable. */ }
      return;
    }

    if (current.menuOpen) options.closeMenu();
    if (!active) return;
    active = false;
    if (readHistoryState()[stateKey] !== undefined) {
      backPending = true;
      options.history.back();
    }
  }

  function handlePopState() {
    const current = options.current();
    if (backPending) {
      backPending = false;
      active = false;
      if (current.immersive) pushEntry(current.appKey);
      return true;
    }
    if (!active || !current.immersive) return false;
    active = false;
    if (current.menuOpen) {
      options.closeMenu();
      pushEntry(current.appKey);
      return true;
    }
    if (current.overlayOpen && options.closeOverlay()) {
      pushEntry(current.appKey);
      return true;
    }
    if (current.browserFullscreen) {
      void options.exitBrowserFullscreen().finally(() => pushEntry(options.current().appKey));
      return true;
    }
    options.returnToWorkspace();
    return true;
  }

  function dispose() {
    active = false;
    if (readHistoryState()[stateKey] !== undefined) options.history.back();
  }

  return { sync, handlePopState, dispose };
}
